/**
 * Drains `scrape_jobs` (local SQLite, `src/db/`) one at a time, sleeping
 * between jobs — never parallel (plan 02 §2/§4). This is the "operator
 * enqueues, then walks away" background process (§6/§7): nothing in
 * Restoria waits on it, and it has no owning UI, just this CLI.
 *
 * Usage:
 *   npm run worker -- enqueue --source google --area Ηλιούπολη --name "Ο Υμηττός" --url https://...
 *   npm run worker -- drain
 *   npm run purge [-- --dry-run]    (forget old data, see src/db/purge.ts)
 *   npm run purge -- --business-id 12 [--dry-run] [--include-client]    (erase one business now)
 *   npm run worker -- mark-client --id 12 | --name "Dr Name" [--undo]
 */

import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CircuitBreaker,
  closeActiveSessions,
  DEFAULT_PACING,
  SourceQueue,
  sleep as abortableSleep,
  withOccasionalLongPause,
  type PacingConfig,
} from "./core/browser.js";
import { normalizeName } from "./core/dedupe.js";
import type { CandidateRef, SourceAdapter } from "./core/SourceAdapter.js";
import type { Vertical } from "./core/canonical.js";
import { closeDatabase, openDatabase } from "./db/index.js";
import { runPurge, runPurgeBusiness } from "./db/purge.js";
import {
  enqueueScrapeJob,
  findBusinessByNameAddress,
  findBusinessesByNameNorm,
  findBusinessByPlaceId,
  inTransaction,
  markScrapeJobStatus,
  nextScrapeJob,
  postponeScrapeJob,
  getBusinessById,
  rescheduleScrapeJob,
  setBusinessIsClient,
  upsertBusiness,
  upsertBusinessSource,
  type ScrapeJobRow,
} from "./db/queries.js";
import { createDoctoranytimeAdapter } from "./adapters/doctoranytime.js";
import { createEfoodAdapter } from "./adapters/efood.js";
import { createFacebookAdapter } from "./adapters/facebook.js";
import { createGoogleAdapter } from "./adapters/google.js";
import { createInstagramAdapter } from "./adapters/instagram.js";
import { createTiktokAdapter } from "./adapters/tiktok.js";
import { createVriskoAdapter } from "./adapters/vrisko.js";
import { createWoltAdapter } from "./adapters/wolt.js";
import { createXrysosOdigosAdapter } from "./adapters/xrysos-odigos.js";

export interface AdapterFactoryOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export type AdapterFactory = (options: AdapterFactoryOptions) => SourceAdapter;

/** Every registered source, keyed by the same string `scrape_jobs.source`
 * stores (each adapter's own exported `SOURCE` constant). */
export const DEFAULT_ADAPTER_FACTORIES: Record<string, AdapterFactory> = {
  efood: createEfoodAdapter,
  wolt: createWoltAdapter,
  google: createGoogleAdapter,
  instagram: createInstagramAdapter,
  facebook: createFacebookAdapter,
  tiktok: createTiktokAdapter,
  doctoranytime: createDoctoranytimeAdapter,
  xrysosOdigos: createXrysosOdigosAdapter,
  vrisko: createVriskoAdapter,
};

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
// Anchored to the repo root (not the current folder) so `data/` and `.profiles/`
// always land inside this repo, where `.gitignore` covers them.
const DEFAULT_DB_PATH = path.join(REPO_ROOT, "data", "restoria-ingest.sqlite");
/** Downloaded images live in <mediaDir>/<businessId>/; `purge` deletes files only inside it. */
const DEFAULT_MEDIA_DIR = path.join(REPO_ROOT, "data", "media");
const DEFAULT_PROFILE_DIR = path.join(REPO_ROOT, ".profiles");
const DEFAULT_IDLE_POLL_MS = 30_000;
/** A job that fails this many times is marked "failed" and never retried
 * automatically, so a permanently broken target stops being re-hit. */
export const MAX_ATTEMPTS = 5;

/**
 * Fold a successful scrape into the `businesses`/`business_sources` tables
 * (plan 02 §4/§5). This is a **last-write-wins** merge per field — a field
 * this scrape didn't provide falls back to whatever the existing row
 * already had, so a job that only ever fills in `phone` can't clobber a
 * `coords` another source already set. It is deliberately NOT the fuller
 * per-field source-priority merge `dedupe.ts`'s `mergeSourcedField`/
 * `mergeCanonicalFields` support — wiring that in is worth doing once
 * multiple sources routinely scrape the *same* business and disagree, which
 * isn't exercised yet. Catalog items (menu/services) aren't upserted here
 * either: no adapter's `scrape()` currently returns them in `fields` (see
 * `efood.ts`'s docblock) — this is a known gap for a later pass, not
 * silently dropped by oversight.
 *
 * Identity, inherited from `db/queries.ts`'s `upsertBusiness`: a business
 * with a `place_id` (only ever true for `google.ts`, see below) matches
 * reliably across any number of re-scrapes; one without matches by
 * `(name_norm, address)` **exactly**, where "no address" is itself a
 * matchable state (so a source that never gives a street address, like
 * Instagram, updates its one row on every re-scrape). A business first
 * scraped with no address and later scraped WITH one still creates a
 * second row instead of updating the first (see `worker.test.ts`'s test
 * naming this gap directly). Fixing it generally is a `dedupe.ts`/schema
 * change, not something to special-case here.
 */
export function upsertFromRecord(
  db: ReturnType<typeof openDatabase>,
  record: Awaited<ReturnType<SourceAdapter["scrape"]>>,
): number {
  const fields = record.fields;
  const name = fields.name ?? record.ref.name;
  const nameNorm = normalizeName(name);
  const address = fields.address?.value ?? null;
  // Only Google's CandidateRef.externalId is Places-identifier-shaped;
  // every other source's externalId is that source's own opaque id/URL,
  // which must never be written into (or matched against) `place_id`.
  const placeId = record.ref.source === "google" ? record.ref.externalId : null;

  const existing = placeId
    ? findBusinessByPlaceId(db, placeId)
    : findBusinessByNameAddress(db, nameNorm, address);

  const businessId = upsertBusiness(db, {
    vertical: record.ref.vertical,
    placeId: placeId ?? existing?.place_id ?? null,
    name,
    nameNorm,
    area: record.ref.area,
    city: existing?.city ?? record.ref.area,
    lat: fields.coords?.value.lat ?? existing?.lat ?? null,
    lng: fields.coords?.value.lng ?? existing?.lng ?? null,
    phone: fields.phone?.value ?? existing?.phone ?? null,
    email: fields.email?.value ?? existing?.email ?? null,
    address: address ?? existing?.address ?? null,
    websiteVerdict: existing?.website_verdict ?? null,
    websiteUrl: existing?.website_url ?? null,
    qualityScore: existing?.quality_score ?? 0,
  });

  upsertBusinessSource(db, {
    businessId,
    source: record.ref.source,
    url: record.ref.profileUrl,
    rawJson: record.raw,
    scrapedAt: record.scrapedAt,
  });

  return businessId;
}

export interface WorkerOptions {
  db: ReturnType<typeof openDatabase>;
  queue: SourceQueue;
  circuitBreaker: CircuitBreaker;
  profileDir: string;
  adapters?: Record<string, AdapterFactory>;
  pacing?: PacingConfig;
  rngImpl?: () => number;
  nowImpl?: () => string;
  /** Failed scrapes allowed before a job is marked "failed" for good (default MAX_ATTEMPTS). */
  maxAttempts?: number;
}

export type DrainResult = "drained" | "skipped-circuit-open" | "failed" | "empty";

/** Pop and process exactly one due job, or report that the queue is empty. */
export async function drainOnce(options: WorkerOptions): Promise<DrainResult> {
  const now = options.nowImpl ?? (() => new Date().toISOString());
  const job: ScrapeJobRow | undefined = nextScrapeJob(options.db, now());
  if (!job) return "empty";

  if (options.circuitBreaker.isOpen(job.source)) {
    const state = options.circuitBreaker.getState(job.source);
    const resumeAt = state?.resumeAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
    postponeScrapeJob(
      options.db,
      job.id,
      resumeAt,
      `source "${job.source}" circuit breaker is open until ${resumeAt}`,
    );
    return "skipped-circuit-open";
  }

  const factory = (options.adapters ?? DEFAULT_ADAPTER_FACTORIES)[job.source];
  if (!factory) {
    markScrapeJobStatus(options.db, job.id, "failed", `no adapter registered for source "${job.source}"`);
    return "failed";
  }

  let ref: CandidateRef;
  try {
    ref = JSON.parse(job.target) as CandidateRef;
  } catch {
    markScrapeJobStatus(options.db, job.id, "failed", "job.target is not valid CandidateRef JSON");
    return "failed";
  }

  const adapter = factory({
    queue: options.queue,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  });

  try {
    // The scrape stays outside the transaction: SQLite transactions here are
    // synchronous and must never span an `await`.
    const record = await adapter.scrape(ref);
    // One transaction, so a crash can never leave a stored business whose job is still "pending".
    inTransaction(options.db, () => {
      upsertFromRecord(options.db, record);
      markScrapeJobStatus(options.db, job.id, "done");
    });
    return "drained";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // `gotoGuarded` trips the breaker on a 429 / CAPTCHA page: wait out the
    // cooldown instead of giving up — being blocked says nothing about the target.
    const blockedUntil = options.circuitBreaker.isOpen(job.source)
      ? options.circuitBreaker.getState(job.source)?.resumeAt
      : undefined;
    if (blockedUntil) {
      rescheduleScrapeJob(options.db, job.id, blockedUntil, message);
      return "failed";
    }

    const attemptsSoFar = job.attempts + 1;
    if (attemptsSoFar >= (options.maxAttempts ?? MAX_ATTEMPTS)) {
      markScrapeJobStatus(options.db, job.id, "failed", `gave up after ${attemptsSoFar} attempts: ${message}`);
      return "failed";
    }

    const pacing = options.pacing ?? DEFAULT_PACING;
    const backoffMs = withOccasionalLongPause(pacing, pacing.betweenBusinesses, options.rngImpl);
    rescheduleScrapeJob(options.db, job.id, new Date(Date.now() + backoffMs).toISOString(), message);
    return "failed";
  }
}

export interface DrainLoopOptions extends WorkerOptions {
  signal?: AbortSignal;
  /** Stop once the queue is empty instead of polling forever — the real
   * CLI leaves this `false` to run as a standing background process;
   * tests and one-shot batch runs set it `true`. */
  stopWhenEmpty?: boolean;
  idlePollMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

/** Drain `scrape_jobs` forever (or until empty, or until `signal` aborts),
 * one job at a time, with a human-paced jittered gap between businesses —
 * never back-to-back, per plan 02 §2. */
export async function drainLoop(options: DrainLoopOptions): Promise<void> {
  const sleep = options.sleepImpl ?? ((ms: number) => abortableSleep(ms, options.signal));
  const pacing = options.pacing ?? DEFAULT_PACING;

  for (;;) {
    if (options.signal?.aborted) return;

    const result = await drainOnce(options);

    if (result === "empty") {
      if (options.stopWhenEmpty) return;
      await sleep(options.idlePollMs ?? DEFAULT_IDLE_POLL_MS);
      continue; // the loop top re-checks the abort signal
    }

    if (options.signal?.aborted) return;
    await sleep(withOccasionalLongPause(pacing, pacing.betweenBusinesses, options.rngImpl));
    if (options.signal?.aborted) return;
  }
}

/** Exit code for "stopped by Ctrl+C" (128 + SIGINT's number 2). */
const EXIT_CODE_INTERRUPTED = 130;

/**
 * First Ctrl+C (or SIGTERM): finish the current job, then stop. Second Ctrl+C: close the
 * browser right away and quit, so no Chromium is left holding the profile lock.
 */
export function installShutdownHandlers(controller: AbortController): void {
  const forceQuit = () => {
    console.log("closing the browser and quitting now");
    closeActiveSessions().finally(() => process.exit(EXIT_CODE_INTERRUPTED));
  };
  const stopAfterCurrentJob = () => {
    console.log("stopping after the current job — press Ctrl+C again to force");
    controller.abort();
    process.once("SIGINT", forceQuit);
  };
  process.once("SIGINT", stopAfterCurrentJob);
  process.once("SIGTERM", stopAfterCurrentJob);
}

// --- CLI ---

/**
 * Mark (or with --undo, unmark) one business as a client, so `purge` never deletes it.
 * Finds it by --id, or by --name (exact, ignoring case and accents); an ambiguous name lists the ids.
 * Returns the lines to print and whether it worked.
 */
export function markClientCommand(
  db: ReturnType<typeof openDatabase>,
  args: string[],
): { lines: string[]; ok: boolean } {
  const idFlag = parseFlag(args, "--id");
  const nameFlag = parseFlag(args, "--name");
  const isClient = !args.includes("--undo");
  if (!idFlag && !nameFlag) {
    return { lines: ['usage: npm run worker -- mark-client (--id <number> or --name "<business>") [--undo]'], ok: false };
  }

  const matches = idFlag
    ? [getBusinessById(db, Number(idFlag))].filter((business) => business !== undefined)
    : findBusinessesByNameNorm(db, normalizeName(nameFlag ?? ""));
  if (matches.length === 0) {
    return { lines: ["no business found"], ok: false };
  }
  if (matches.length > 1) {
    const choices = matches.map((business) => `  --id ${business.id}  ${business.name} (${business.area})`);
    return { lines: ["several businesses have that name, pick one with --id:", ...choices], ok: false };
  }

  const business = matches[0];
  setBusinessIsClient(db, business.id, isClient);
  const label = isClient ? "marked as a client (kept for ever)" : "marked as a prospect again";
  return { lines: [`#${business.id} ${business.name} (${business.area}) ${label}`], ok: true };
}

/**
 * The `purge` command. Without --business-id it applies the retention rules; with --business-id it
 * erases that one business now. Returns the lines to print and whether it worked.
 */
export function purgeCommand(
  db: ReturnType<typeof openDatabase>,
  args: string[],
  mediaRoot: string,
): { lines: string[]; ok: boolean } {
  const dryRun = args.includes("--dry-run");
  if (!args.includes("--business-id")) {
    return { lines: runPurge(db, { dryRun, mediaRoot }), ok: true };
  }

  const businessId = Number(parseFlag(args, "--business-id"));
  if (!Number.isInteger(businessId) || businessId < 1) {
    return { lines: ["usage: npm run purge -- --business-id <number> [--dry-run] [--include-client]"], ok: false };
  }
  const includeClient = args.includes("--include-client");
  return runPurgeBusiness(db, { businessId, dryRun, includeClient, mediaRoot });
}

function parseFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const db = openDatabase(DEFAULT_DB_PATH);

  if (command === "enqueue") {
    const source = parseFlag(args, "--source");
    const area = parseFlag(args, "--area");
    const name = parseFlag(args, "--name");
    const url = parseFlag(args, "--url");
    const vertical = (parseFlag(args, "--vertical") ?? "restaurant") as Vertical;
    if (!source || !area || !name || !url) {
      console.error(
        'usage: npm run worker -- enqueue --source <name> --area <area> --name "<business>" --url <profileUrl> [--vertical restaurant|doctor]',
      );
      process.exitCode = 1;
      closeDatabase(db);
      return;
    }
    const ref: CandidateRef = { source, vertical, externalId: url, name, area, profileUrl: url };
    const { id, created } = enqueueScrapeJob(db, { target: JSON.stringify(ref), source });
    const action = created ? "enqueued" : "already queued as";
    console.log(`${action} scrape_jobs row ${id} for "${name}" (${source})`);
    closeDatabase(db);
    return;
  }

  if (command === "drain") {
    const queue = new SourceQueue();
    const circuitBreaker = new CircuitBreaker();
    console.log("draining scrape_jobs — Ctrl+C to stop");
    const controller = new AbortController();
    installShutdownHandlers(controller);
    await drainLoop({ db, queue, circuitBreaker, profileDir: DEFAULT_PROFILE_DIR, signal: controller.signal });
    await closeActiveSessions();
    closeDatabase(db);
    return;
  }

  if (command === "purge") {
    const outcome = purgeCommand(db, args, DEFAULT_MEDIA_DIR);
    for (const line of outcome.lines) {
      console.log(line);
    }
    process.exitCode = outcome.ok ? 0 : 1;
    closeDatabase(db);
    return;
  }

  if (command === "mark-client") {
    const outcome = markClientCommand(db, args);
    for (const line of outcome.lines) {
      console.log(line);
    }
    process.exitCode = outcome.ok ? 0 : 1;
    closeDatabase(db);
    return;
  }

  console.error("usage: npm run worker -- <enqueue|drain|purge|mark-client> ...");
  process.exitCode = 1;
  closeDatabase(db);
}

// `pathToFileURL` (not a hand-built "file://" string) so this comparison
// is correct on Windows too — a naive template string omits the leading
// "/" before a drive letter that `import.meta.url` always has.
const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
  main();
}
