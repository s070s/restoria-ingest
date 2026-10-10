/**
 * Playwright session management: pacing, randomized delays, backoff, and a
 * circuit-breaker (plan 02 §2's "slow, human, invisible" principle — real
 * browser, one target at a time, never parallel). Every adapter (p02-05/
 * p02-06) calls into this rather than reimplementing pacing/safety itself.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page, type Response } from "playwright";

// --- pacing ---

export interface DelayRange {
  minMs: number;
  maxMs: number;
}

export interface PacingConfig {
  /** Seconds between in-page actions (clicks, scrolls, field fills). */
  betweenActions: DelayRange;
  /** Minutes between one business and the next. */
  betweenBusinesses: DelayRange;
  /** Probability (0..1) that a delay becomes a much longer pause instead —
   * the "occasional longer pause" plan 02 §2 asks for, so gaps don't look
   * like a fixed-interval bot. */
  longPauseChance: number;
  longPause: DelayRange;
}

/** Tunable without code changes — callers can pass their own `PacingConfig`
 * (e.g. from an env var or a config file) to any function here. */
export const DEFAULT_PACING: PacingConfig = {
  betweenActions: { minMs: 2_000, maxMs: 6_000 },
  betweenBusinesses: { minMs: 2 * 60_000, maxMs: 8 * 60_000 },
  longPauseChance: 0.05,
  longPause: { minMs: 15 * 60_000, maxMs: 40 * 60_000 },
};

/** A jittered delay within `range`. `rng` is injectable so tests can assert
 * exact bounds without depending on `Math.random`. */
export function jitteredDelayMs(range: DelayRange, rng: () => number = Math.random): number {
  return Math.round(range.minMs + rng() * (range.maxMs - range.minMs));
}

/** `base`'s jittered delay, except `config.longPauseChance` of the time it
 * draws from `config.longPause` instead. */
export function withOccasionalLongPause(
  config: PacingConfig,
  base: DelayRange,
  rng: () => number = Math.random,
): number {
  if (rng() < config.longPauseChance) {
    return jitteredDelayMs(config.longPause, rng);
  }
  return jitteredDelayMs(base, rng);
}

/** Waits `ms`, or less if `signal` aborts first. It resolves early and never rejects,
 * so a Ctrl+C during a long pacing gap ends the wait at once. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

// --- one target at a time, per source ---

/**
 * Serializes tasks per key (plan 02 §2: "one target at a time — no
 * concurrency across a source"). A simple chained-promise mutex is enough —
 * this tool never runs more than a handful of sources, so no lock-free
 * cleverness is worth the complexity.
 */
export class SourceQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const tail = this.tails.get(key) ?? Promise.resolve();
    const result = tail.then(task, task);
    // Swallow the outcome for chaining purposes only — a failed task must
    // not wedge the queue for the next caller on the same key. The real
    // rejection still propagates through `result`, returned below.
    this.tails.set(key, result.catch(() => undefined));
    return result;
  }
}

// --- backoff + circuit breaker ---

export type BlockSignal = "captcha" | "http429" | "unusual_traffic";

/** Inspect an HTTP response / page signal for a block indicator (plan 02
 * §2's CAPTCHA / 429 / "unusual traffic" triggers). */
export function detectBlockSignal(input: { status?: number; bodyText?: string }): BlockSignal | null {
  if (input.status === 429) return "http429";
  const text = (input.bodyText ?? "").toLowerCase();
  if (text.includes("captcha")) return "captcha";
  if (text.includes("unusual traffic")) return "unusual_traffic";
  return null;
}

/** How much visible page text `gotoGuarded` scans for a block message. */
const BLOCK_TEXT_SCAN_CHARS = 20_000;

export interface GotoGuard {
  source: string;
  circuitBreaker?: CircuitBreaker;
}

/**
 * `page.goto` plus plan 02 §2's block check: a 429, or visible text that mentions
 * a CAPTCHA or "unusual traffic", trips `source`'s circuit breaker and throws, so
 * the worker reschedules the job and `withSourceSession` refuses the source until
 * the cooldown (6 h by default) ends. Known false positive: any page whose visible
 * text contains the word "captcha"; `CircuitBreaker.reset(source)` undoes a trip.
 */
export async function gotoGuarded(
  page: Pick<Page, "goto" | "evaluate">,
  url: string,
  guard: GotoGuard,
): Promise<Response | null> {
  const response = await page.goto(url);
  const bodyText = await page.evaluate(
    (maxChars) => document.body?.innerText?.slice(0, maxChars) ?? "",
    BLOCK_TEXT_SCAN_CHARS,
  );
  const signal = detectBlockSignal({ status: response?.status(), bodyText });
  if (!signal) {
    return response;
  }
  guard.circuitBreaker?.trip(guard.source, signal);
  throw new Error(`blocked by "${guard.source}" (${signal}) at ${url}`);
}

export interface CircuitBreakerState {
  source: string;
  trippedAt: string;
  resumeAt: string;
  reason: BlockSignal;
}

export interface CircuitBreakerOptions {
  /** How long to stop a source for, once tripped. Plan 02 §2 says "hours". */
  cooldownMs: number;
  /** Fired on every trip — plain console logging is enough for v1 (plan
   * 02 §2's "log it, expose a hook the operator can use to get alerted"). */
  onTrip?: (source: string, reason: BlockSignal, resumeAt: Date) => void;
}

const DEFAULT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export class CircuitBreaker {
  private readonly states = new Map<string, CircuitBreakerState>();
  private readonly options: CircuitBreakerOptions;

  constructor(options: Partial<CircuitBreakerOptions> = {}) {
    this.options = { cooldownMs: DEFAULT_COOLDOWN_MS, ...options };
  }

  isOpen(source: string, now: Date = new Date()): boolean {
    const state = this.states.get(source);
    if (!state) return false;
    return now.getTime() < new Date(state.resumeAt).getTime();
  }

  trip(source: string, reason: BlockSignal, now: Date = new Date()): void {
    const resumeAt = new Date(now.getTime() + this.options.cooldownMs);
    this.states.set(source, {
      source,
      trippedAt: now.toISOString(),
      resumeAt: resumeAt.toISOString(),
      reason,
    });
    console.error(
      `[circuit-breaker] "${source}" tripped (${reason}) — paused until ${resumeAt.toISOString()}`,
    );
    this.options.onTrip?.(source, reason, resumeAt);
  }

  reset(source: string): void {
    this.states.delete(source);
  }

  getState(source: string): CircuitBreakerState | undefined {
    return this.states.get(source);
  }
}

// --- persistent, encrypted-at-rest browser profiles ---

/**
 * At-rest encryption for a source's persistent-profile directory (cookies,
 * local storage — the throwaway account's session), per plan 02 §9's
 * re-verify item.
 *
 * Chosen: Windows' built-in NTFS EFS (`cipher.exe /e`), not an app-level
 * encrypted container. EFS is transparent — Chromium reads/writes the
 * profile normally while the operator is logged into Windows, and the
 * files are opaque to anyone else reading the disk directly (another OS
 * install, a pulled drive) — which is the threat this actually guards
 * against; it is NOT protection against someone logged in as the
 * operator's own Windows account. An app-level container (VeraCrypt/7z-AES)
 * would need to be mounted/unmounted around every session and can't be
 * written to while Chromium holds the profile's SQLite cookie DB open, so
 * it's the wrong tool for a directory a live browser process keeps writing
 * to. This only runs on win32 (the operator's OS); other platforms are a
 * documented no-op — pick the OS-native equivalent if this tool ever runs
 * elsewhere (macOS FileVault already covers the whole disk; Linux would
 * want gocryptfs/eCryptfs per-directory).
 *
 * EFS is NOT available on Windows Home editions (the Owner's PC): `cipher` exits 0 but
 * prints `[ERR]` and encrypts nothing, so the exit code is no signal. On Home the real
 * protection is Chromium's own DPAPI-encrypted cookie store plus BitLocker device
 * encryption if it is on. `launchSourceSession` therefore warns clearly instead of
 * blocking the Owner, and refuses only when REQUIRE_ENCRYPTED_PROFILE_ENV is "1".
 */
export type ProfileEncryptionStatus = "encrypted" | "unsupported" | "failed" | "not-win32";

export interface EncryptDeps {
  exec?: (file: string, args: string[]) => string;
  platform?: NodeJS.Platform;
}

/** Set to "1" to make a launch fail when the profile dir could not be EFS-encrypted. */
export const REQUIRE_ENCRYPTED_PROFILE_ENV = "RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE";

/** cipher.exe exits 0 even when EFS is unavailable (Windows Home prints `[ERR]` + `The request is
 * not supported` and encrypts 0 files), so the exit code is NOT the signal — its output is. */
export function ensureProfileDirEncrypted(dir: string, deps: EncryptDeps = {}): ProfileEncryptionStatus {
  mkdirSync(dir, { recursive: true });
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") return "not-win32";

  const exec =
    deps.exec ?? ((file, args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  let output: string;
  try {
    output = exec("cipher", ["/e", "/s:" + dir]);
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    const failureText = String(failure.stdout ?? "") + String(failure.stderr ?? "") + String(failure.message ?? "");
    return /not supported/i.test(failureText) ? "unsupported" : "failed";
  }
  return /\[ERR\]|not supported/i.test(output) ? "unsupported" : "encrypted";
}

/** Profile dirs already warned about, so a long drain does not repeat the warning every job. */
const warnedProfileDirs = new Set<string>();

/**
 * What to do with the encryption status of `dir`: nothing for "encrypted"/"not-win32",
 * refuse (throw) when the Owner asked for strict mode, otherwise warn once and go on.
 */
export function enforceProfileEncryption(
  dir: string,
  status: ProfileEncryptionStatus,
  env: Record<string, string | undefined> = process.env,
): void {
  if (status === "encrypted" || status === "not-win32") return;
  if (env[REQUIRE_ENCRYPTED_PROFILE_ENV] === "1") {
    throw new Error(
      `[browser] profile dir ${dir} is not EFS-encrypted (${status}) and ${REQUIRE_ENCRYPTED_PROFILE_ENV}=1 is set — refusing to launch`,
    );
  }
  if (warnedProfileDirs.has(dir)) return;
  warnedProfileDirs.add(dir);
  console.error(
    `[browser] WARNING: profile dir ${dir} is NOT EFS-encrypted (${status}; EFS does not exist on Windows Home). ` +
      `Only Chromium's cookie encryption and disk encryption (BitLocker) protect it. ` +
      `Set ${REQUIRE_ENCRYPTED_PROFILE_ENV}=1 to refuse to run in that case.`,
  );
}

export interface SessionOptions {
  /** Adapter/source name — one persistent profile directory per source. */
  source: string;
  /** Root directory holding every source's profile subdirectory. */
  profileDir: string;
  /** Real (headed) browser by default — plan 02 §2 asks for "a real
   * browser", and a headed Chromium is a strictly weaker bot signal than a
   * headless one. Adapters may override for unattended background runs. */
  headless?: boolean;
}

/** Launch (or reattach to) `source`'s persistent Chromium profile. */
export async function launchSourceSession(options: SessionOptions): Promise<BrowserContext> {
  const userDataDir = path.join(options.profileDir, options.source);
  enforceProfileEncryption(userDataDir, ensureProfileDirEncrypted(userDataDir));
  return chromium.launchPersistentContext(userDataDir, {
    headless: options.headless ?? false,
  });
}

/** Every browser context that is open right now, so a shutdown can close them all. */
const activeContexts = new Set<BrowserContext>();

/** Close every open browser context (Ctrl+C path). A context that fails to close must not stop the others. */
export async function closeActiveSessions(): Promise<void> {
  await Promise.allSettled([...activeContexts].map((context) => context.close()));
  activeContexts.clear();
}

export interface PacedSessionOptions extends SessionOptions {
  circuitBreaker?: CircuitBreaker;
}

/**
 * Run `task` against a fresh session for `source`, serialized against any
 * other in-flight task on the same source (one target at a time — plan 02
 * §2) and refusing to run at all while that source's circuit breaker is
 * open. Closes the browser context whether `task` succeeds or throws.
 *
 * This is the one entry point adapters (p02-05/p02-06) are expected to call
 * — it is what makes pacing/safety non-optional rather than something each
 * adapter has to remember to reimplement.
 */
export function withSourceSession<T>(
  queue: SourceQueue,
  options: PacedSessionOptions,
  task: (context: BrowserContext) => Promise<T>,
): Promise<T> {
  return queue.run(options.source, async () => {
    if (options.circuitBreaker?.isOpen(options.source)) {
      const state = options.circuitBreaker.getState(options.source);
      throw new Error(`circuit breaker open for "${options.source}" until ${state?.resumeAt}`);
    }
    const context = await launchSourceSession(options);
    activeContexts.add(context);
    try {
      return await task(context);
    } finally {
      activeContexts.delete(context);
      await context.close();
    }
  });
}
