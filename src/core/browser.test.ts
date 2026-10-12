import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CircuitBreaker,
  closeActiveSessions,
  DEFAULT_PACING,
  detectBlockSignal,
  enforceProfileEncryption,
  ensureProfileDirEncrypted,
  isDriveDeviceEncrypted,
  gotoGuarded,
  jitteredDelayMs,
  sleep,
  SourceQueue,
  withOccasionalLongPause,
  withSourceSession,
} from "./browser.js";

test("jitteredDelayMs stays within the given range", () => {
  const range = { minMs: 1000, maxMs: 2000 };
  for (let i = 0; i < 50; i++) {
    const delay = jitteredDelayMs(range, Math.random);
    assert.ok(delay >= range.minMs && delay <= range.maxMs, `${delay} out of [${range.minMs}, ${range.maxMs}]`);
  }
});

test("jitteredDelayMs is exact at the rng's extremes", () => {
  const range = { minMs: 1000, maxMs: 2000 };
  assert.equal(jitteredDelayMs(range, () => 0), 1000);
  assert.equal(jitteredDelayMs(range, () => 1), 2000);
});

test("withOccasionalLongPause draws from the base range when rng clears the long-pause chance", () => {
  const delay = withOccasionalLongPause(DEFAULT_PACING, DEFAULT_PACING.betweenActions, () => 0.999);
  assert.ok(
    delay >= DEFAULT_PACING.betweenActions.minMs && delay <= DEFAULT_PACING.betweenActions.maxMs,
  );
});

test("withOccasionalLongPause draws from the long-pause range when rng is under the chance threshold", () => {
  const delay = withOccasionalLongPause(DEFAULT_PACING, DEFAULT_PACING.betweenActions, () => 0);
  assert.ok(delay >= DEFAULT_PACING.longPause.minMs && delay <= DEFAULT_PACING.longPause.maxMs);
});

test("detectBlockSignal flags a 429 status", () => {
  assert.equal(detectBlockSignal({ status: 429 }), "http429");
});

test("detectBlockSignal flags CAPTCHA / unusual-traffic body text, case-insensitively", () => {
  assert.equal(detectBlockSignal({ bodyText: "Please solve this CAPTCHA" }), "captcha");
  assert.equal(detectBlockSignal({ bodyText: "Our systems detected UNUSUAL TRAFFIC" }), "unusual_traffic");
});

test("detectBlockSignal returns null for an ordinary response", () => {
  assert.equal(detectBlockSignal({ status: 200, bodyText: "ok" }), null);
  assert.equal(detectBlockSignal({}), null);
});

test("CircuitBreaker trips on a simulated 429 and stays open until the cooldown elapses", () => {
  const breaker = new CircuitBreaker({ cooldownMs: 60_000 });
  const now = new Date("2026-01-01T00:00:00Z");
  const signal = detectBlockSignal({ status: 429 });
  assert.equal(signal, "http429");

  breaker.trip("google", signal!, now);
  assert.equal(breaker.isOpen("google", now), true);
  assert.equal(breaker.isOpen("google", new Date(now.getTime() + 30_000)), true);
  assert.equal(breaker.isOpen("google", new Date(now.getTime() + 60_001)), false);
});

test("CircuitBreaker is per-source — tripping one source leaves another closed", () => {
  const breaker = new CircuitBreaker({ cooldownMs: 60_000 });
  const now = new Date("2026-01-01T00:00:00Z");
  breaker.trip("google", "http429", now);
  assert.equal(breaker.isOpen("doctoranytime", now), false);
});

test("CircuitBreaker.reset immediately closes the breaker", () => {
  const breaker = new CircuitBreaker({ cooldownMs: 60_000 });
  const now = new Date("2026-01-01T00:00:00Z");
  breaker.trip("doctoranytime", "captcha", now);
  assert.equal(breaker.isOpen("doctoranytime", now), true);
  breaker.reset("doctoranytime");
  assert.equal(breaker.isOpen("doctoranytime", now), false);
});

test("CircuitBreaker calls onTrip with the source, reason, and resume time", () => {
  const calls: Array<[string, string, Date]> = [];
  const breaker = new CircuitBreaker({
    cooldownMs: 1000,
    onTrip: (source, reason, resumeAt) => calls.push([source, reason, resumeAt]),
  });
  const now = new Date("2026-01-01T00:00:00Z");
  breaker.trip("vrisko", "unusual_traffic", now);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], "vrisko");
  assert.deepEqual(calls[0][1], "unusual_traffic");
  assert.equal(calls[0][2].toISOString(), new Date(now.getTime() + 1000).toISOString());
});

test("SourceQueue serializes tasks on the same key in submission order", async () => {
  const queue = new SourceQueue();
  const order: number[] = [];
  const a = queue.run("google", async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push(1);
  });
  const b = queue.run("google", async () => {
    order.push(2);
  });
  await Promise.all([a, b]);
  assert.deepEqual(order, [1, 2]);
});

test("SourceQueue does not serialize tasks across different keys", async () => {
  const queue = new SourceQueue();
  const order: string[] = [];
  const slow = queue.run("google", async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    order.push("google");
  });
  const fast = queue.run("doctoranytime", async () => {
    order.push("doctoranytime");
  });
  await Promise.all([slow, fast]);
  assert.deepEqual(order, ["doctoranytime", "google"]);
});

test("SourceQueue propagates a task's rejection without wedging later tasks on the same key", async () => {
  const queue = new SourceQueue();
  await assert.rejects(
    queue.run("google", async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  const result = await queue.run("google", async () => "still works");
  assert.equal(result, "still works");
});

type GuardedPage = Parameters<typeof gotoGuarded>[0];

/** A browser page stand-in: `goto` answers with `status` (or null), the page text is `bodyText`. */
function fakePage(status: number | null, bodyText: string): GuardedPage {
  const response = status === null ? null : { status: () => status };
  return {
    goto: async () => response,
    evaluate: async () => bodyText,
  } as unknown as GuardedPage;
}

test("gotoGuarded trips the circuit breaker and throws on a 429", async () => {
  const circuitBreaker = new CircuitBreaker();
  await assert.rejects(gotoGuarded(fakePage(429, ""), "https://x.test", { source: "s", circuitBreaker }), /http429/);
  assert.equal(circuitBreaker.isOpen("s"), true);
});

test("gotoGuarded trips on an 'unusual traffic' page even with status 200", async () => {
  const circuitBreaker = new CircuitBreaker();
  const page = fakePage(200, "Our systems have detected unusual traffic from your computer");
  await assert.rejects(gotoGuarded(page, "https://x.test", { source: "s", circuitBreaker }));
  assert.equal(circuitBreaker.getState("s")?.reason, "unusual_traffic");
});

test("gotoGuarded returns the response of a normal page and leaves the breaker closed", async () => {
  const circuitBreaker = new CircuitBreaker();
  const response = await gotoGuarded(fakePage(200, "normal page"), "https://x.test", { source: "s", circuitBreaker });
  assert.equal(response?.status(), 200);
  assert.equal(circuitBreaker.isOpen("s"), false);
});

test("gotoGuarded passes through a navigation without a response", async () => {
  const circuitBreaker = new CircuitBreaker();
  const response = await gotoGuarded(fakePage(null, ""), "https://x.test", { source: "s", circuitBreaker });
  assert.equal(response, null);
  assert.equal(circuitBreaker.isOpen("s"), false);
});

test("sleep resolves early on abort", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const startedAt = Date.now();
  await sleep(10_000, controller.signal);
  assert.ok(Date.now() - startedAt < 1_000);
});

test("sleep resolves at once when the signal is already aborted", async () => {
  const startedAt = Date.now();
  await sleep(10_000, AbortSignal.abort());
  assert.ok(Date.now() - startedAt < 1_000);
});

/** Chromium keeps its profile files locked for a moment after it closes: retry the delete for a few seconds. */
async function removeWhenReleased(dir: string): Promise<void> {
  const attempts = 25;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return;
    } catch (error) {
      if (attempt === attempts) throw error;
      await sleep(200);
    }
  }
}

test("closeActiveSessions closes a context opened by withSourceSession", async () => {
  const profileDir = mkdtempSync(path.join(tmpdir(), "ingest-session-"));
  try {
    const task = withSourceSession(new SourceQueue(), { source: "fixture", profileDir, headless: true }, (context) => {
      const contextClosed = new Promise<void>((resolve) => context.on("close", () => resolve()));
      setTimeout(() => void closeActiveSessions(), 200);
      return contextClosed;
    });
    await task; // settles only if closeActiveSessions really closed the browser
  } finally {
    await removeWhenReleased(profileDir);
  }
});

/** Runs `check` with a fresh temp directory and always deletes it. */
function withTempDir(check: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "ingest-enc-"));
  try {
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('ensureProfileDirEncrypted returns "unsupported" when cipher exits 0 but reports [ERR] (Windows Home)', () =>
  withTempDir((dir) => {
    const exec = () =>
      " Setting the directory X to encrypt new files [ERR]\r\nX: The request is not supported.\r\n0 file(s) [or directorie(s)] within 1 directorie(s) were encrypted.";
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "unsupported");
    assert.ok(existsSync(dir));
  }));

test('ensureProfileDirEncrypted returns "encrypted" when cipher output has no error marker', () =>
  withTempDir((dir) => {
    const exec = () => " Encrypting files in X\r\n1 file(s) [or directorie(s)] within 1 directorie(s) were encrypted.";
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "encrypted");
  }));

test('ensureProfileDirEncrypted returns "failed" when cipher throws for another reason', () =>
  withTempDir((dir) => {
    const exec = () => {
      throw new Error("boom");
    };
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "failed");
  }));

test('ensureProfileDirEncrypted returns "not-win32" elsewhere without calling cipher', () =>
  withTempDir((dir) => {
    const exec = () => {
      throw new Error("must not run");
    };
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "linux" }), "not-win32");
  }));

test("enforceProfileEncryption warns once and does not block when EFS is unavailable", () => {
  const messages: string[] = [];
  const originalError = console.error;
  console.error = (message: string) => void messages.push(message);
  try {
    enforceProfileEncryption("warn-dir", "unsupported", {});
    enforceProfileEncryption("warn-dir", "unsupported", {});
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /NOT EFS-encrypted/);
});

test("enforceProfileEncryption refuses when the strict flag is set, and stays quiet for encrypted dirs", () => {
  const strict = { RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE: "1" };
  assert.throws(() => enforceProfileEncryption("strict-dir", "unsupported", strict), /refusing to launch/);
  assert.throws(() => enforceProfileEncryption("strict-dir", "failed", strict), /refusing to launch/);
  enforceProfileEncryption("strict-dir", "encrypted", strict);
  enforceProfileEncryption("strict-dir", "not-win32", strict);
});

// --- whole-disk (BitLocker / Device encryption) detection ---

const CIPHER_UNSUPPORTED_OUTPUT =
  " Setting the directory X to encrypt new files [ERR]\r\nX: The request is not supported.\r\n0 file(s) were encrypted.";

/** A fake command runner: `cipher` answers like Windows Home, `powershell` answers `bitLockerAnswer`
 * (or throws when it is an Error). Records every file it was asked to run. */
function fakeHomeEditionRunner(bitLockerAnswer: string | Error) {
  const commandsRun: string[] = [];
  const exec = (file: string): string => {
    commandsRun.push(file);
    if (file === "cipher") return CIPHER_UNSUPPORTED_OUTPUT;
    if (bitLockerAnswer instanceof Error) throw bitLockerAnswer;
    return bitLockerAnswer;
  };
  return { exec, commandsRun };
}

test('ensureProfileDirEncrypted returns "device-encrypted" when EFS is unsupported but the drive is BitLocker-protected', () =>
  withTempDir((dir) => {
    const { exec } = fakeHomeEditionRunner("1\r\n");
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "device-encrypted");
  }));

test('ensureProfileDirEncrypted keeps "unsupported" when the drive is not BitLocker-protected', () =>
  withTempDir((dir) => {
    const { exec } = fakeHomeEditionRunner("0\r\n");
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "unsupported");
  }));

test('ensureProfileDirEncrypted keeps "unsupported" when the drive answer is unknown (command fails or empty)', () =>
  withTempDir((dir) => {
    const failing = fakeHomeEditionRunner(new Error("powershell not found"));
    assert.equal(ensureProfileDirEncrypted(dir, { exec: failing.exec, platform: "win32" }), "unsupported");
    const empty = fakeHomeEditionRunner("");
    assert.equal(ensureProfileDirEncrypted(dir, { exec: empty.exec, platform: "win32" }), "unsupported");
  }));

test("ensureProfileDirEncrypted does not ask about the drive when EFS worked", () =>
  withTempDir((dir) => {
    const commandsRun: string[] = [];
    const exec = (file: string): string => {
      commandsRun.push(file);
      return " 1 file(s) [or directorie(s)] within 1 directorie(s) were encrypted.";
    };
    assert.equal(ensureProfileDirEncrypted(dir, { exec, platform: "win32" }), "encrypted");
    assert.deepEqual(commandsRun, ["cipher"]);
  }));

test("isDriveDeviceEncrypted asks about the drive letter of the folder and is false off Windows", () => {
  const askedScripts: string[] = [];
  const exec = (_file: string, args: string[]): string => {
    askedScripts.push(args[args.length - 1]);
    return "1";
  };
  assert.equal(isDriveDeviceEncrypted("D:/profiles/google", { exec, platform: "win32" }), true);
  assert.match(askedScripts[0], /NameSpace\('D:'\)/);
  assert.equal(isDriveDeviceEncrypted("/home/me/profiles", { exec, platform: "linux" }), false);
  assert.equal(askedScripts.length, 1, "no command is run off Windows");
});

test("enforceProfileEncryption stays quiet for a device-encrypted dir, also in strict mode", () => {
  const messages: string[] = [];
  const originalError = console.error;
  console.error = (message: string) => void messages.push(message);
  try {
    enforceProfileEncryption("device-dir", "device-encrypted", {});
    enforceProfileEncryption("device-dir", "device-encrypted", { RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE: "1" });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(messages, []);
});
