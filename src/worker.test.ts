import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CircuitBreaker, DEFAULT_PACING, gotoGuarded, SourceQueue } from "./core/browser.js";
import { openDatabase } from "./db/index.js";
import { enqueueScrapeJob, getBusinessById, listBusinessSources, nextScrapeJob } from "./db/queries.js";
import { drainLoop, drainOnce, installShutdownHandlers, resolveDataPaths, upsertFromRecord, type AdapterFactory } from "./worker.js";
import type { CandidateRef, SourceAdapter, SourceRecord } from "./core/SourceAdapter.js";

/** better-sqlite3 handles and statements made by these tests stay referenced until the
 * process exits: on Node 24 the garbage collector can crash the test process
 * ("(env) != nullptr") when it frees one mid-run. At exit they are freed safely. */
const keptAlive: unknown[] = [];
function keepAlive<T>(value: T): T {
  keptAlive.push(value);
  return value;
}

function withTempDb<T>(run: (db: ReturnType<typeof openDatabase>) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-worker-"));
  const db = keepAlive(openDatabase(path.join(dir, "test.sqlite")));
  return run(db).finally(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

function fixtureRef(overrides: Partial<CandidateRef> = {}): CandidateRef {
  return {
    source: "fixture",
    vertical: "doctor",
    externalId: "fixture-1",
    name: "Fixture Doctor",
    area: "Ηλιούπολη",
    profileUrl: "https://example.test/fixture-1",
    ...overrides,
  };
}

/** A mocked adapter (per the todo's own Verify wording) — never touches
 * Playwright/network, just returns canned results so the worker's own
 * dispatch/pacing/backoff logic is what's under test. */
function mockAdapter(behavior: {
  scrape?: (ref: CandidateRef) => Promise<SourceRecord>;
}): AdapterFactory {
  return () =>
    ({
      source: "fixture",
      async discover() {
        return [];
      },
      async scrape(ref: CandidateRef) {
        if (behavior.scrape) return behavior.scrape(ref);
        return { ref, scrapedAt: new Date().toISOString(), raw: {}, fields: { name: ref.name } };
      },
      async detectWebsite() {
        return { verdict: "MAYBE", websiteUrl: null, reason: "mock" };
      },
    }) satisfies SourceAdapter;
}

test("drainOnce returns 'empty' when there are no due jobs", () =>
  withTempDb(async (db) => {
    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      adapters: { fixture: mockAdapter({}) },
    });
    assert.equal(result, "empty");
  }));

test("drainOnce dispatches to the right adapter by source, upserts, and marks the job done", () =>
  withTempDb(async (db) => {
    const ref = fixtureRef();
    enqueueScrapeJob(db, { target: JSON.stringify(ref), source: "fixture" });

    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      adapters: {
        fixture: mockAdapter({
          scrape: async (r) => ({
            ref: r,
            scrapedAt: "2026-09-07T00:00:00Z",
            raw: { ok: true },
            fields: {
              name: r.name,
              phone: { value: "2109901234", provenance: { source: "fixture", scrapedAt: "2026-09-07T00:00:00Z" } },
            },
          }),
        }),
      },
    });

    assert.equal(result, "drained");
    assert.equal(nextScrapeJob(db), undefined); // no longer pending

    const business = getBusinessById(db, 1);
    assert.equal(business?.name, "Fixture Doctor");
    assert.equal(business?.phone, "2109901234");

    const sources = listBusinessSources(db, 1);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].source, "fixture");
  }));

test("drainOnce reschedules with backoff on adapter failure, without crashing", () =>
  withTempDb(async (db) => {
    const { id: jobId } = enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef()), source: "fixture" });

    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      rngImpl: () => 0.9, // clear the long-pause chance -> a bounded, predictable backoff
      adapters: {
        fixture: mockAdapter({
          scrape: async () => {
            throw new Error("simulated adapter failure");
          },
        }),
      },
    });

    assert.equal(result, "failed");
    const row = keepAlive(db.prepare("SELECT * FROM scrape_jobs WHERE id = ?")).get(jobId) as { status: string; last_error: string; attempts: number };
    assert.equal(row.status, "pending");
    assert.equal(row.last_error, "simulated adapter failure");
    assert.equal(row.attempts, 1);
  }));

test("drainOnce fails a job outright when no adapter is registered for its source", () =>
  withTempDb(async (db) => {
    enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef({ source: "unknown-source" })), source: "unknown-source" });
    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      adapters: {},
    });
    assert.equal(result, "failed");
  }));

test("drainOnce skips (and reschedules) a job whose source's circuit breaker is open, without calling the adapter", () =>
  withTempDb(async (db) => {
    enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef()), source: "fixture" });
    const circuitBreaker = new CircuitBreaker({ cooldownMs: 60_000 });
    circuitBreaker.trip("fixture", "http429");

    let scrapeCalled = false;
    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker,
      profileDir: "unused",
      adapters: {
        fixture: mockAdapter({
          scrape: async () => {
            scrapeCalled = true;
            throw new Error("should never be called");
          },
        }),
      },
    });

    assert.equal(result, "skipped-circuit-open");
    assert.equal(scrapeCalled, false);
  }));

test("upsertFromRecord preserves an existing field a later same-business scrape doesn't provide", () =>
  withTempDb(async (db) => {
    // A place_id-bearing (google) ref, since that's the identity key that
    // stays stable across scrapes regardless of which other fields each
    // one happens to fill in — see the next test for the name+address
    // fallback's real limitation.
    const ref = fixtureRef({ source: "google", externalId: "google-place-1" });
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-01T00:00:00Z",
      raw: {},
      fields: {
        name: ref.name,
        phone: { value: "2101111111", provenance: { source: "google", scrapedAt: "2026-09-01T00:00:00Z" } },
      },
    });
    // A second scrape only updates the address — phone must survive.
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-07T00:00:00Z",
      raw: {},
      fields: {
        name: ref.name,
        address: { value: "Λεωφόρος Ειρήνης 12", provenance: { source: "google", scrapedAt: "2026-09-07T00:00:00Z" } },
      },
    });

    const business = getBusinessById(db, 1);
    assert.equal(business?.phone, "2101111111");
    assert.equal(business?.address, "Λεωφόρος Ειρήνης 12");
  }));

test("upsertFromRecord's name+address fallback (no place_id) creates a second row once an address becomes known — a known identity-matching gap, not a regression", () =>
  withTempDb(async (db) => {
    // Documents a real limitation inherited from db/queries.ts's own
    // upsertBusiness (p02-02): without a place_id, identity is
    // (name_norm, address) *exactly* — a business scraped with no address
    // yet, then later scraped WITH one, doesn't match its own earlier row.
    // Only a place_id-bearing source (google.ts) is immune to this; fixing
    // it generally (e.g. falling back to name+area) is a dedupe.ts/schema
    // refinement outside this worker's scope.
    const ref = fixtureRef(); // no source: "google" -> no place_id
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-01T00:00:00Z",
      raw: {},
      fields: { name: ref.name },
    });
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-07T00:00:00Z",
      raw: {},
      fields: {
        name: ref.name,
        address: { value: "Λεωφόρος Ειρήνης 12", provenance: { source: "fixture", scrapedAt: "2026-09-07T00:00:00Z" } },
      },
    });

    const first = getBusinessById(db, 1);
    const second = getBusinessById(db, 2);
    assert.equal(first?.address, null);
    assert.equal(second?.address, "Λεωφόρος Ειρήνης 12");
  }));

test("upsertFromRecord without place_id or address updates the same row on re-scrape", () =>
  withTempDb(async (db) => {
    // Instagram, Facebook and TikTok never give a street address, so "no
    // address" must itself match: one business row and one source row, no
    // matter how many times the same page is scraped.
    const ref = fixtureRef(); // no source: "google" -> no place_id
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-01T00:00:00Z",
      raw: {},
      fields: { name: ref.name },
    });
    await upsertFromRecord(db, {
      ref,
      scrapedAt: "2026-09-07T00:00:00Z",
      raw: {},
      fields: { name: ref.name },
    });

    assert.equal(getBusinessById(db, 2), undefined);
    const sources = listBusinessSources(db, 1);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].scraped_at, "2026-09-07T00:00:00Z");
  }));

test("drainLoop drains multiple queued jobs one at a time with a pacing gap between them, then stops when empty", () =>
  withTempDb(async (db) => {
    for (let i = 0; i < 3; i++) {
      enqueueScrapeJob(db, {
        target: JSON.stringify(fixtureRef({ externalId: `fixture-${i}`, name: `Fixture ${i}` })),
        source: "fixture",
      });
    }

    const sleepCalls: number[] = [];
    const drained: string[] = [];

    await drainLoop({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      stopWhenEmpty: true,
      sleepImpl: async (ms) => {
        sleepCalls.push(ms);
      },
      rngImpl: () => 0.9,
      adapters: {
        fixture: mockAdapter({
          scrape: async (r) => {
            drained.push(r.name);
            return { ref: r, scrapedAt: new Date().toISOString(), raw: {}, fields: { name: r.name } };
          },
        }),
      },
    });

    assert.deepEqual(drained, ["Fixture 0", "Fixture 1", "Fixture 2"]);
    // One human-paced sleep between each drained job — never back-to-back.
    assert.equal(sleepCalls.length, 3);
    for (const ms of sleepCalls) {
      assert.ok(ms > 0, "expected a positive pacing delay between jobs");
    }
  }));

test("drainLoop returns promptly when the signal aborts during the between-business sleep", () =>
  withTempDb(async (db) => {
    for (let i = 0; i < 2; i++) {
      enqueueScrapeJob(db, {
        target: JSON.stringify(fixtureRef({ externalId: `fixture-${i}`, name: `Fixture ${i}` })),
        source: "fixture",
      });
    }
    const controller = new AbortController();
    const drained: string[] = [];
    setTimeout(() => controller.abort(), 50);

    const startedAt = Date.now();
    await drainLoop({
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      signal: controller.signal,
      // A 10 s gap with the real sleep: only an abortable sleep can end the loop in under a second.
      pacing: { ...DEFAULT_PACING, betweenBusinesses: { minMs: 10_000, maxMs: 10_000 }, longPauseChance: 0 },
      adapters: {
        fixture: mockAdapter({
          scrape: async (r) => {
            drained.push(r.name);
            return { ref: r, scrapedAt: new Date().toISOString(), raw: {}, fields: { name: r.name } };
          },
        }),
      },
    });

    assert.ok(Date.now() - startedAt < 1_000, "the loop should stop right after the abort");
    assert.equal(drained.length, 1);
  }));

test("the first SIGINT aborts the drain signal", () => {
  const controller = new AbortController();
  const listenersBefore = new Set(process.listeners("SIGINT"));
  installShutdownHandlers(controller);
  try {
    process.emit("SIGINT");
    assert.equal(controller.signal.aborted, true);
  } finally {
    // Remove the handlers this test added (including the force-quit one), so nothing can exit the test process.
    for (const name of ["SIGINT", "SIGTERM"] as const) {
      for (const listener of process.listeners(name)) {
        if (!listenersBefore.has(listener)) process.removeListener(name, listener);
      }
    }
  }
});

/** A time far enough ahead that every rescheduled job is due again. */
const FAR_FUTURE = () => "2100-01-01T00:00:00.000Z";

function readJob(db: ReturnType<typeof openDatabase>, id: number) {
  return keepAlive(db.prepare("SELECT * FROM scrape_jobs WHERE id = ?")).get(id) as {
    status: string;
    attempts: number;
    next_run_at: string;
    last_error: string;
  };
}

test("drainOnce marks a job failed for good after maxAttempts failures", () =>
  withTempDb(async (db) => {
    const { id } = enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef()), source: "fixture" });
    const options = {
      db,
      queue: new SourceQueue(),
      circuitBreaker: new CircuitBreaker(),
      profileDir: "unused",
      rngImpl: () => 0.9,
      nowImpl: FAR_FUTURE,
      maxAttempts: 2,
      adapters: {
        fixture: mockAdapter({
          scrape: async () => {
            throw new Error("target is gone");
          },
        }),
      },
    };

    await drainOnce(options);
    assert.equal(readJob(db, id).status, "pending");
    await drainOnce(options);

    const job = readJob(db, id);
    assert.equal(job.status, "failed");
    assert.match(job.last_error, /gave up after 2 attempts: target is gone/);
    assert.equal(await drainOnce(options), "empty");
  }));

test("a 429 seen by gotoGuarded pauses the job until the breaker's resumeAt and never gives up", () =>
  withTempDb(async (db) => {
    const { id } = enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef()), source: "fixture" });
    const circuitBreaker = new CircuitBreaker();
    const blockedPage = {
      goto: async () => ({ status: () => 429 }),
      evaluate: async () => "",
    } as unknown as Parameters<typeof gotoGuarded>[0];

    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker,
      profileDir: "unused",
      maxAttempts: 1,
      adapters: {
        fixture: mockAdapter({
          scrape: async (ref) => {
            await gotoGuarded(blockedPage, ref.profileUrl, { source: "fixture", circuitBreaker });
            throw new Error("unreachable");
          },
        }),
      },
    });

    assert.equal(result, "failed");
    const job = readJob(db, id);
    assert.equal(job.status, "pending");
    assert.equal(job.next_run_at, circuitBreaker.getState("fixture")?.resumeAt);
    assert.match(job.last_error, /http429/);
  }));

test("waiting out an open circuit breaker does not count as an attempt", () =>
  withTempDb(async (db) => {
    const { id } = enqueueScrapeJob(db, { target: JSON.stringify(fixtureRef()), source: "fixture" });
    const circuitBreaker = new CircuitBreaker();
    circuitBreaker.trip("fixture", "captcha");

    const result = await drainOnce({
      db,
      queue: new SourceQueue(),
      circuitBreaker,
      profileDir: "unused",
      adapters: { fixture: mockAdapter({}) },
    });

    assert.equal(result, "skipped-circuit-open");
    assert.equal(readJob(db, id).attempts, 0);
  }));

test("resolveDataPaths: without the setting, data stays under <repo>/data", () => {
  const paths = resolveDataPaths({}, path.join("repo", "root"));
  assert.equal(paths.dbPath, path.join("repo", "root", "data", "restoria-ingest.sqlite"));
  assert.equal(paths.mediaDir, path.join("repo", "root", "data", "media"));
  assert.equal(paths.intakeDir, path.join("repo", "root", "data", "intake"));
});

test("resolveDataPaths: an empty setting counts as not set", () => {
  const paths = resolveDataPaths({ RESTORIA_INGEST_DATA_DIR: "  " }, path.join("repo", "root"));
  assert.equal(paths.dbPath, path.join("repo", "root", "data", "restoria-ingest.sqlite"));
});

test("resolveDataPaths: RESTORIA_INGEST_DATA_DIR moves database, media and intake files together", () => {
  const dataDir = path.resolve("practice-data");
  const paths = resolveDataPaths({ RESTORIA_INGEST_DATA_DIR: dataDir }, path.join("repo", "root"));
  assert.equal(paths.dbPath, path.join(dataDir, "restoria-ingest.sqlite"));
  assert.equal(paths.mediaDir, path.join(dataDir, "media"));
  assert.equal(paths.intakeDir, path.join(dataDir, "intake"));
});

test("the CLI creates its database inside RESTORIA_INGEST_DATA_DIR", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-datadir-"));
  try {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/worker.ts", "prospects"], {
      env: { ...process.env, RESTORIA_INGEST_DATA_DIR: dir },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /0 prospect\(s\)/);
    assert.ok(existsSync(path.join(dir, "restoria-ingest.sqlite")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
