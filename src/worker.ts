/**
 * Drains `scrape_jobs` (local SQLite, `src/db/`) one at a time, sleeping
 * between jobs — never parallel (plan 02 §2/§4). This is the "operator
 * enqueues, then walks away" background process (§6/§7): nothing in
 * Restoria waits on it, and it has no owning UI, just this CLI.
 *
 * Usage:
 *   npm run worker -- enqueue --source google --area Ηλιούπολη --name "Dr Example" --url https://...
 *   npm run worker -- drain
 *   npm run purge [-- --dry-run]    (forget old data, see src/db/purge.ts)
 *   npm run purge -- --business-id 12 [--dry-run] [--include-client]    (erase one business now)
 *   npm run worker -- mark-client --id 12 | --name "Dr Name" [--undo]
 *   npm run worker -- prospects [--area Ηλιούπολη] [--verdict NONE|MAYBE|ALL] [--csv list.csv]    (doctors to pitch)
 *   npm run worker -- intake --id 12 [--specialty Ουρολόγος] [--out file.json] [--legacy]    (demo-site quick-start file for Restoria's «Εισαγωγή αρχείου…»; --legacy = the old intake JSON)
 *
 * Set RESTORIA_INGEST_DATA_DIR=<folder> to keep the database, media and intake files there instead of in `data/`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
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
import { DEFAULT_VERTICAL, isVertical, mapCore, type PresenceKey } from "./core/canonical.js";
import { cleanScrapedPhone, isRestoriaEmail, isRestoriaPhone } from "./core/restoria-formats.js";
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
  listBusinessMedia,
  listBusinessSources,
  listCatalogItems,
  listProspects,
  rescheduleScrapeJob,
  setBusinessIsClient,
  upsertBusiness,
  upsertBusinessSource,
  type BusinessRow,
  type ProspectRow,
  type ScrapeJobRow,
} from "./db/queries.js";
import { createDoctoranytimeAdapter } from "./adapters/doctoranytime.js";
import { createFacebookAdapter } from "./adapters/facebook.js";
import { createGoogleAdapter } from "./adapters/google.js";
import { createInstagramAdapter } from "./adapters/instagram.js";
import { createTiktokAdapter } from "./adapters/tiktok.js";
import { createVriskoAdapter } from "./adapters/vrisko.js";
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
/** Optional: move the database, media and intake folders under another folder (practice, tests). */
export const DATA_DIR_ENV = "RESTORIA_INGEST_DATA_DIR";

export interface DataPaths {
  dbPath: string;
  /** Downloaded images live in <mediaDir>/<businessId>/; `purge` deletes files only inside it. */
  mediaDir: string;
  /** Demo-site files written by `intake` (gitignored with the rest of `data/`). */
  intakeDir: string;
}

/** Where the data lives: `<repoRoot>/data` unless RESTORIA_INGEST_DATA_DIR names another folder. */
export function resolveDataPaths(
  env: Record<string, string | undefined> = process.env,
  repoRoot: string = REPO_ROOT,
): DataPaths {
  const override = env[DATA_DIR_ENV]?.trim();
  const dataDir = override ? path.resolve(override) : path.join(repoRoot, "data");
  return {
    dbPath: path.join(dataDir, "restoria-ingest.sqlite"),
    mediaDir: path.join(dataDir, "media"),
    intakeDir: path.join(dataDir, "intake"),
  };
}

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
 * either: no adapter's `scrape()` currently returns them in `fields` — this
 * is a known gap for a later pass, not silently dropped by oversight.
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

const PROSPECT_COLUMNS = ["id", "name", "area", "city", "phone", "verdict", "sources", "last seen"] as const;
const CSV_BOM = "﻿";
/** Source names whose profile URL is itself a `presence` link on a doctor site (Restoria's doctor presence keys). */
const URL_PRESENCE_SOURCES: readonly PresenceKey[] = ["doctoranytime", "xrysosOdigos", "vrisko"];
/** Every key of Restoria's doctor `Presence` (`src/lib/schema.ts`); each one is sent, null when unknown, so no example
 *  placeholder link survives a merge onto the doctor example. */
const DOCTOR_PRESENCE_KEYS = ["google", "googleMaps", "doctoranytime", "xrysosOdigos", "vrisko"] as const;
/** Flags that must be followed by a value; a bare one is a typo, not "all areas" or "no file". */
const VALUE_FLAGS = ["--area", "--verdict", "--csv", "--id", "--out", "--specialty"] as const;

function prospectCells(row: ProspectRow): string[] {
  return [
    String(row.id),
    row.name,
    row.area,
    row.city,
    row.phone ?? "",
    row.website_verdict ?? "",
    String(row.sources_count),
    row.last_seen_at.slice(0, 10),
  ];
}

/** Scraped text that starts like a spreadsheet formula ("=", "+", "-", "@") is run by Excel; a leading ' keeps it text.
 *  Only a value that is a whole phone number ("+30 210 …") stays as it is. */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) && !isRestoriaPhone(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** The Google Maps link a Google source stored, or undefined when its raw data is missing or unreadable. */
function storedGoogleMapsUrl(rawJson: string): string | undefined {
  try {
    const googleMapsUrl = (JSON.parse(rawJson) as { googleMapsUrl?: unknown }).googleMapsUrl;
    return typeof googleMapsUrl === "string" && googleMapsUrl ? googleMapsUrl : undefined;
  } catch {
    return undefined;
  }
}

/** Writes `content` to a new file; refuses (returns an error line) if the file already exists. */
function writeNewFile(file: string, content: string): string | undefined {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content, { encoding: "utf8", flag: "wx" });
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return `${file} already exists — pick another name or delete it yourself; nothing was written`;
    }
    return `could not write ${file}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * The `prospects` command: doctors that are not clients, by website verdict (default NONE = no website;
 * ALL = NONE + MAYBE + never-checked rows). Prints a table; --csv also writes a UTF-8 file with a BOM
 * (so Excel reads Greek) and refuses to overwrite. Reads only the local database.
 */
export function prospectsCommand(
  db: ReturnType<typeof openDatabase>,
  args: string[],
): { lines: string[]; ok: boolean } {
  const bareFlag = flagWithoutValue(args);
  if (bareFlag) return { lines: [`${bareFlag} needs a value`], ok: false };
  const verdictFlag = (parseFlag(args, "--verdict") ?? "NONE").toUpperCase();
  if (!["NONE", "MAYBE", "ALL"].includes(verdictFlag)) {
    return { lines: ["usage: npm run worker -- prospects [--area <area>] [--verdict NONE|MAYBE|ALL] [--csv <file>]"], ok: false };
  }

  const rows = listProspects(db, {
    vertical: DEFAULT_VERTICAL,
    area: parseFlag(args, "--area"),
    verdicts: verdictFlag === "ALL" ? ["NONE", "MAYBE"] : [verdictFlag],
    includeUnchecked: verdictFlag === "ALL",
  });
  const cells = rows.map(prospectCells);
  const widths = PROSPECT_COLUMNS.map((title, index) => Math.max(title.length, ...cells.map((row) => row[index].length)));
  const formatRow = (row: readonly string[]) => row.map((cell, index) => cell.padEnd(widths[index])).join("  ").trimEnd();
  const lines = [formatRow(PROSPECT_COLUMNS), ...cells.map(formatRow), `${rows.length} prospect(s)`];

  const csvFile = parseFlag(args, "--csv");
  if (csvFile) {
    const csv = [PROSPECT_COLUMNS, ...cells].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
    const problem = writeNewFile(csvFile, CSV_BOM + csv);
    if (problem) return { lines: [problem], ok: false };
    lines.push(`wrote ${csvFile}`);
  }
  return { lines, ok: true };
}

/** A file-name-safe version of a business name (letters and digits of any alphabet, e.g. Greek). */
function slugForFile(name: string): string {
  const slug = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug || "business";
}

/** The doctor `presence` links: every key a doctor site has, the URL when a stored source supplies it, else null. */
function presenceFromSources(
  db: ReturnType<typeof openDatabase>,
  businessId: number,
): Record<(typeof DOCTOR_PRESENCE_KEYS)[number], string | null> {
  const presence = Object.fromEntries(DOCTOR_PRESENCE_KEYS.map((key) => [key, null])) as Record<
    (typeof DOCTOR_PRESENCE_KEYS)[number],
    string | null
  >;
  for (const source of listBusinessSources(db, businessId)) {
    if (URL_PRESENCE_SOURCES.includes(source.source as PresenceKey) && source.url) {
      presence[source.source as "doctoranytime" | "xrysosOdigos" | "vrisko"] = source.url;
    }
    const googleMapsUrl = source.source === "google" && source.raw_json ? storedGoogleMapsUrl(source.raw_json) : undefined;
    if (googleMapsUrl) presence.googleMaps = googleMapsUrl;
  }
  return presence;
}

/** The IntakePayload (Restoria `intake/payload.ts`) for one stored business, plus what the Owner must still fill. */
export function buildIntakePayload(
  db: ReturnType<typeof openDatabase>,
  business: BusinessRow,
  now: string = new Date().toISOString(),
): { payload: Record<string, unknown>; missing: string[] } {
  const provenance = { source: "local database", scrapedAt: business.updated_at };
  const stamp = <T>(value: T) => ({ value, provenance });
  const core = mapCore({
    name: business.name,
    area: business.area,
    city: business.city,
    phone: business.phone ? stamp(business.phone) : null,
    email: business.email ? stamp(business.email) : null,
    address: business.address ? stamp(business.address) : null,
    coords: business.lat !== null && business.lng !== null ? stamp({ lat: business.lat, lng: business.lng }) : null,
    websiteVerdict: null, // a demo has no domain of its own
    websiteUrl: null,
    presence: {}, // replaced below by the full doctor key set
  });

  // Restoria refuses the whole import over one phone or e-mail it cannot read, so only values it accepts go in.
  const { phone, others: otherPhones } = cleanScrapedPhone(business.phone);
  core.contact.phone = phone;
  const storedEmail = business.email?.trim() ?? "";
  core.contact.email = storedEmail && isRestoriaEmail(storedEmail) ? storedEmail : null;

  const missing: string[] = [];
  if (!phone && business.phone) missing.push(`seed.contact.phone (the stored «${business.phone}» is not a phone number Restoria accepts)`);
  if (!phone && !business.phone) missing.push("seed.contact.phone (no phone stored)");
  if (!core.contact.address.full) missing.push("seed.contact.address.full (no address stored)");
  if (storedEmail && !core.contact.email) missing.push(`seed.contact.email (the stored «${storedEmail}» is not an e-mail Restoria accepts; left empty)`);

  // Restoria refuses a service without a name; such rows are left out.
  const catalog = listCatalogItems(db, business.id);
  const namedItems = catalog.filter((item) => item.name.trim() !== "");
  if (namedItems.length < catalog.length) missing.push(`items (${catalog.length - namedItems.length} service(s) without a name left out)`);

  const sourceUrls = listBusinessSources(db, business.id).flatMap((source) => (source.url ? [source.url] : []));
  const storedPhoneNote = business.phone && business.phone.trim() !== phone ? ` Τηλέφωνο όπως βρέθηκε: «${business.phone.trim()}».` : "";
  const storedEmailNote = storedEmail && !core.contact.email ? ` Email όπως βρέθηκε: «${storedEmail}».` : "";
  const notes =
    "Δοκιμαστικό (demo) site που φτιάχτηκε από δημόσιες καταχωρίσεις με το restoria-ingest. " +
    "Δεν το έστειλε ο ίδιος ο γιατρός." +
    storedPhoneNote +
    (otherPhones.length ? ` Άλλα τηλέφωνα: ${otherPhones.join(", ")}.` : "") +
    storedEmailNote +
    (sourceUrls.length ? ` Πηγές: ${sourceUrls.join(", ")}` : "");

  const payload = {
    vertical: business.vertical,
    seed: { ...core, presence: presenceFromSources(db, business.id), noindex: true },
    items: namedItems.map((item) => {
      const price = item.price_label ?? (item.price !== null ? String(item.price) : undefined);
      return {
        name: item.name.trim(),
        ...(price ? { price } : {}),
        ...(item.description ? { description: item.description } : {}),
      };
    }),
    photos: listBusinessMedia(db, business.id).map((media) => ({ filename: path.basename(media.file_path) })),
    submittedAt: now,
    notes,
  };
  return { payload, missing };
}

/** Restoria's quick-start file (`quickstart-types.ts`: `QUICKSTART_KIND`, `TEMPLATE_VERSION`), the one format every intake writes. */
const QUICKSTART_KIND = "restoria-quickstart";
const QUICKSTART_TEMPLATE_VERSION = 1;
/** The picture types the quick-start reader takes (`quickstart-read.ts`'s `IMAGE_EXTENSIONS`) and the most photos one file holds. */
const QUICKSTART_PHOTO_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"] as const;
const MAX_QUICKSTART_PHOTOS = 50;
/** `duration` of a stored service is in minutes (the doctor fixtures: 20, 30). */
const MINUTES_WORD = "λεπτά";
/**
 * The catalogue's `maxLength` of the texts a scraped business fills (`quickstart-catalogue.ts`; a test compares them).
 * Restoria refuses the whole file when one text is longer, so an over-long value is moved or left out here.
 */
export const QUICKSTART_MAX_LENGTH = {
  "doctor.name": 120,
  "contact.street": 120,
  "contact.area": 80,
  "contact.city": 80,
  "services.*.name": 120,
  "services.*.description": 300,
  "services.*.body": 6000,
} as const;

/** A text in both languages, as the quick-start file writes a translatable field. */
const bilingual = (el: string, en: string | null = "") => ({ el, en: en ?? "" });

/** Whether both sides of a text are within the catalogue's limit (Restoria measures the trimmed text). */
const fitsLimit = (text: { el: string; en: string }, limit: number): boolean => text.el.trim().length <= limit && text.en.trim().length <= limit;

/** The warning line for a text that is over its limit and so left out (it goes with «fill … before importing»). */
const tooLongNote = (key: string, limit: number): string => `${key} (a stored text is over Restoria's ${limit} characters: left out)`;

/**
 * The quick-start file (`kind: "restoria-quickstart"`) for one stored business, plus what the Owner must still fill.
 * It holds what the database knows: the name, the phone and e-mail Restoria accepts, the scraped address (as the
 * street, because no adapter splits it), the coordinates, the listing links, the services with their texts and the
 * photo names. The specialty is not stored anywhere: it comes from `options.specialty` or stays missing. What the
 * quick-start format has no field for (prices, the demo note, the source links) goes into `_instructions`, which the
 * editor never reads back.
 */
export function buildQuickstartIntake(
  db: ReturnType<typeof openDatabase>,
  business: BusinessRow,
  options: { specialty?: string; now?: string } = {},
): { file: Record<string, unknown>; missing: string[]; photoNames: string[] } {
  const values: Record<string, unknown> = {};
  const missing: string[] = [];

  const doctorName = bilingual(business.name);
  if (fitsLimit(doctorName, QUICKSTART_MAX_LENGTH["doctor.name"])) values["doctor.name"] = doctorName;
  else missing.push(tooLongNote("doctor.name", QUICKSTART_MAX_LENGTH["doctor.name"]));
  const specialty = options.specialty?.trim() ?? "";
  if (specialty) values["doctor.specialty"] = specialty;
  else missing.push("doctor.specialty (the database does not hold it: rerun with --specialty <Restoria's specialty, e.g. Ουρολόγος>)");

  // Restoria drops an invalid optional value and refuses nothing over it, but a dropped phone leaves the site without one.
  const { phone, others: otherPhones } = cleanScrapedPhone(business.phone);
  if (phone) values["contact.phone"] = phone;
  else missing.push(business.phone ? `contact.phone (the stored «${business.phone}» is not a phone number Restoria accepts)` : "contact.phone (no phone stored)");
  const storedEmail = business.email?.trim() ?? "";
  if (storedEmail && isRestoriaEmail(storedEmail)) values["contact.email"] = storedEmail;
  else if (storedEmail) missing.push(`contact.email (the stored «${storedEmail}» is not an e-mail Restoria accepts; left out)`);

  const scrapedAddress = business.address?.trim() ?? "";
  if (!scrapedAddress) missing.push("contact.street (no address stored)");
  else if (fitsLimit(bilingual(scrapedAddress), QUICKSTART_MAX_LENGTH["contact.street"])) values["contact.street"] = bilingual(scrapedAddress);
  else missing.push(tooLongNote("contact.street", QUICKSTART_MAX_LENGTH["contact.street"]));
  for (const [key, stored] of [["contact.area", business.area], ["contact.city", business.city]] as const) {
    if (!stored) continue;
    if (fitsLimit(bilingual(stored), QUICKSTART_MAX_LENGTH[key])) values[key] = bilingual(stored);
    else missing.push(tooLongNote(key, QUICKSTART_MAX_LENGTH[key]));
  }
  if (business.lat !== null && business.lng !== null) {
    values["contact.lat"] = String(business.lat);
    values["contact.lng"] = String(business.lng);
  }

  const presence = presenceFromSources(db, business.id);
  for (const key of DOCTOR_PRESENCE_KEYS) {
    if (presence[key]) values[`links.${key}`] = presence[key];
  }

  const catalog = listCatalogItems(db, business.id);
  const namedItems = catalog.filter((item) => item.name.trim() !== "");
  if (namedItems.length < catalog.length) missing.push(`services (${catalog.length - namedItems.length} service(s) without a name left out)`);
  // A service whose name is over the limit is left out whole (Restoria drops an item without a name anyway).
  const fittingItems = namedItems.filter((item) => {
    const fits = fitsLimit(bilingual(item.name.trim(), item.name_en?.trim()), QUICKSTART_MAX_LENGTH["services.*.name"]);
    if (!fits) missing.push(`services (the service «${item.name.trim().slice(0, 30)}…» is left out: its name is over Restoria's ${QUICKSTART_MAX_LENGTH["services.*.name"]} characters)`);
    return fits;
  });
  fittingItems.forEach((item, index) => {
    const prefix = `services.${index + 1}`;
    values[`${prefix}.name`] = bilingual(item.name.trim(), item.name_en?.trim());
    if (item.description) {
      const description = bilingual(item.description, item.description_en);
      // A long text of a service belongs in its full text («Αναλυτικό κείμενο»), the short description keeps nothing.
      if (fitsLimit(description, QUICKSTART_MAX_LENGTH["services.*.description"])) values[`${prefix}.description`] = description;
      else if (fitsLimit(description, QUICKSTART_MAX_LENGTH["services.*.body"])) values[`${prefix}.body`] = description;
      else missing.push(tooLongNote(`${prefix}.description`, QUICKSTART_MAX_LENGTH["services.*.body"]));
    }
    if (item.duration !== null) values[`${prefix}.duration`] = `${item.duration} ${MINUTES_WORD}`;
  });

  const allPhotoNames = listBusinessMedia(db, business.id).map((media) => path.basename(media.file_path));
  const usablePhotoNames = allPhotoNames.filter((name) => QUICKSTART_PHOTO_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension)));
  const photoNames = usablePhotoNames.slice(0, MAX_QUICKSTART_PHOTOS);
  if (photoNames.length < allPhotoNames.length) missing.push(`photos (${allPhotoNames.length - photoNames.length} left out: not a JPG, PNG or WebP, or over ${MAX_QUICKSTART_PHOTOS})`);
  photoNames.forEach((name, index) => {
    values[`gallery.${index + 1}.photo`] = name;
  });

  const sourceUrls = listBusinessSources(db, business.id).flatMap((source) => (source.url ? [source.url] : []));
  const prices = namedItems.flatMap((item) => {
    const price = item.price_label ?? (item.price !== null ? String(item.price) : "");
    return price ? [`${item.name.trim()}: ${price}`] : [];
  });
  const instructions = [
    "Δοκιμαστικό (demo) site που φτιάχτηκε από δημόσιες καταχωρίσεις με το restoria-ingest. Δεν το έστειλε ο ίδιος ο γιατρός.",
    ...(otherPhones.length ? [`Άλλα τηλέφωνα: ${otherPhones.join(", ")}.`] : []),
    ...(business.phone && business.phone.trim() !== phone ? [`Τηλέφωνο όπως βρέθηκε: «${business.phone.trim()}».`] : []),
    ...(prices.length ? [`Τιμές που βρέθηκαν (το αρχείο δεν έχει πεδίο τιμής): ${prices.join("; ")}.`] : []),
    ...(sourceUrls.length ? [`Πηγές: ${sourceUrls.join(", ")}`] : []),
    `Φτιάχτηκε στις ${options.now ?? new Date().toISOString()}.`,
  ];

  const file = {
    _instructions: instructions,
    kind: QUICKSTART_KIND,
    templateVersion: QUICKSTART_TEMPLATE_VERSION,
    locales: ["el", "en"],
    labels: "el",
    values,
  };
  return { file, missing, photoNames };
}

/**
 * The `intake` command: writes Restoria's quick-start file for one stored business (client or prospect — it says
 * which), the file «Εισαγωγή αρχείου…» in the editor reads with no typing afterwards. `--specialty` gives the one
 * detail the database lacks. `--legacy` writes the old intake JSON for «Εισαγωγή φόρμας» instead. Refuses to
 * overwrite. Reads only the local database.
 */
export function intakeCommand(
  db: ReturnType<typeof openDatabase>,
  args: string[],
  defaultOutDir: string,
): { lines: string[]; ok: boolean } {
  const bareFlag = flagWithoutValue(args);
  if (bareFlag) return { lines: [`${bareFlag} needs a value`], ok: false };
  const businessId = Number(parseFlag(args, "--id"));
  if (!Number.isInteger(businessId) || businessId < 1) {
    return { lines: ["usage: npm run worker -- intake --id <businessId> [--specialty <name>] [--out <file>] [--legacy]"], ok: false };
  }
  const business = getBusinessById(db, businessId);
  if (!business) return { lines: [`no business with id ${businessId}`], ok: false };

  const legacy = args.includes("--legacy");
  const built = legacy ? buildIntakePayload(db, business) : buildQuickstartIntake(db, business, { specialty: parseFlag(args, "--specialty") });
  const content = legacy ? (built as ReturnType<typeof buildIntakePayload>).payload : (built as ReturnType<typeof buildQuickstartIntake>).file;
  const outFile = parseFlag(args, "--out") ?? path.join(defaultOutDir, `${business.id}-${slugForFile(business.name)}.json`);
  const problem = writeNewFile(outFile, JSON.stringify(content, null, 2) + "\n");
  if (problem) return { lines: [problem], ok: false };

  const kind = business.is_client ? "a client" : "a prospect";
  const lines = [`#${business.id} ${business.name} (${business.area}) is ${kind}`, `wrote ${outFile}`];
  for (const field of built.missing) lines.push(`WARNING: fill ${field} before importing`);
  if (legacy) {
    lines.push("street and zip are left blank (the scraped address is in address.full); fix by hand if wanted");
    return { lines, ok: true };
  }
  const photoNames = (built as ReturnType<typeof buildQuickstartIntake>).photoNames;
  lines.push("the scraped address is the street: fix by hand if wanted");
  if (photoNames.length) lines.push(`${photoNames.length} photo(s) are named in the file: pick them with it in the editor (they are in the media folder of #${business.id})`);
  return { lines, ok: true };
}

function parseFlag(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/** The first value flag given without a value (`--csv` at the end, or `--area --csv x`), else undefined. */
function flagWithoutValue(args: string[]): string | undefined {
  return VALUE_FLAGS.find((flag) => {
    const index = args.indexOf(flag);
    if (index === -1) return false;
    const value = args[index + 1];
    return value === undefined || value.startsWith("--") || value.trim() === "";
  });
}

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const dataPaths = resolveDataPaths();
  const db = openDatabase(dataPaths.dbPath);

  if (command === "enqueue") {
    const source = parseFlag(args, "--source");
    const area = parseFlag(args, "--area");
    const name = parseFlag(args, "--name");
    const url = parseFlag(args, "--url");
    const vertical = parseFlag(args, "--vertical") ?? DEFAULT_VERTICAL;
    if (!source || !area || !name || !url || !isVertical(vertical)) {
      console.error(
        'usage: npm run worker -- enqueue --source <name> --area <area> --name "<business>" --url <profileUrl> [--vertical doctor]',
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
    const outcome = purgeCommand(db, args, dataPaths.mediaDir);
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

  if (command === "prospects") {
    const outcome = prospectsCommand(db, args);
    for (const line of outcome.lines) {
      console.log(line);
    }
    process.exitCode = outcome.ok ? 0 : 1;
    closeDatabase(db);
    return;
  }

  if (command === "intake") {
    const outcome = intakeCommand(db, args, dataPaths.intakeDir);
    for (const line of outcome.lines) {
      console.log(line);
    }
    process.exitCode = outcome.ok ? 0 : 1;
    closeDatabase(db);
    return;
  }

  console.error("usage: npm run worker -- <enqueue|drain|purge|mark-client|prospects|intake> ...");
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
