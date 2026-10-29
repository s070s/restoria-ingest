/**
 * Typed upsert/read helpers for every table in `schema.sql` (plan 02 §6).
 * Kept as plain functions over a `Database.Database` handle rather than a
 * repository class — every adapter/worker already has to open its own `db`
 * (there is no shared connection pool to hide), so a class would only add a
 * constructor no one needs.
 */

import type Database from "better-sqlite3";

// --- prepared-statement cache and transactions ---

/** One statement cache per open handle; a WeakMap lets a closed, dropped
 * handle take its statements with it. */
const statementCache = new WeakMap<Database.Database, Map<string, Database.Statement>>();

/** `statement(db, sql)`, compiled once per handle and reused on every later call. */
export function statement(db: Database.Database, sql: string): Database.Statement {
  let statementsForDb = statementCache.get(db);
  if (!statementsForDb) {
    statementsForDb = new Map();
    statementCache.set(db, statementsForDb);
  }
  let cached = statementsForDb.get(sql);
  if (!cached) {
    cached = db.prepare(sql);
    statementsForDb.set(sql, cached);
  }
  return cached;
}

/** Run `work` in one transaction: every write inside commits together, or
 * all roll back if it throws. `work` must be synchronous (no `await`). */
export function inTransaction<T>(db: Database.Database, work: () => T): T {
  return db.transaction(work)();
}

// --- businesses ---

export interface BusinessRow {
  id: number;
  vertical: string;
  place_id: string | null;
  name: string;
  name_norm: string;
  area: string;
  city: string;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  website_verdict: string | null;
  website_url: string | null;
  quality_score: number;
  /** 1 = a client (never purged), 0 = a prospect. */
  is_client: number;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

export interface UpsertBusinessInput {
  vertical: string;
  placeId: string | null;
  name: string;
  nameNorm: string;
  area: string;
  city: string;
  lat?: number | null;
  lng?: number | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  websiteVerdict?: string | null;
  websiteUrl?: string | null;
  qualityScore?: number;
}

/**
 * Idempotent upsert keyed by `placeId` when present, else the normalized
 * `(nameNorm, address)` pair (plan 02 §6) — re-scraping the same business
 * bumps `last_seen_at`/`updated_at` and keeps the original `first_seen_at`.
 */
export function upsertBusiness(
  db: Database.Database,
  input: UpsertBusinessInput,
  now: string = new Date().toISOString(),
): number {
  const existing = input.placeId
    ? findBusinessByPlaceId(db, input.placeId)
    : findBusinessByNameAddress(db, input.nameNorm, input.address ?? null);

  if (existing) {
    statement(db,
      `UPDATE businesses SET
         vertical = ?, place_id = ?, name = ?, name_norm = ?, area = ?, city = ?,
         lat = ?, lng = ?, phone = ?, email = ?, address = ?,
         website_verdict = ?, website_url = ?, quality_score = ?,
         last_seen_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.vertical,
      input.placeId,
      input.name,
      input.nameNorm,
      input.area,
      input.city,
      input.lat ?? null,
      input.lng ?? null,
      input.phone ?? null,
      input.email ?? null,
      input.address ?? null,
      input.websiteVerdict ?? null,
      input.websiteUrl ?? null,
      input.qualityScore ?? 0,
      now,
      now,
      existing.id,
    );
    return existing.id;
  }

  const result = statement(db,
      `INSERT INTO businesses (
         vertical, place_id, name, name_norm, area, city, lat, lng, phone, email, address,
         website_verdict, website_url, quality_score, first_seen_at, last_seen_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.vertical,
      input.placeId,
      input.name,
      input.nameNorm,
      input.area,
      input.city,
      input.lat ?? null,
      input.lng ?? null,
      input.phone ?? null,
      input.email ?? null,
      input.address ?? null,
      input.websiteVerdict ?? null,
      input.websiteUrl ?? null,
      input.qualityScore ?? 0,
      now,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

export function findBusinessByPlaceId(
  db: Database.Database,
  placeId: string,
): BusinessRow | undefined {
  return statement(db, `SELECT * FROM businesses WHERE place_id = ?`).get(placeId) as
    | BusinessRow
    | undefined;
}

/**
 * Exact `(name_norm, address)` lookup. A NULL `address` is a real identity
 * value, not a wildcard: it matches only rows stored with no address, so a
 * business that never has a street address (Instagram, Facebook, TikTok) is
 * found again on every re-scrape.
 */
export function findBusinessByNameAddress(
  db: Database.Database,
  nameNorm: string,
  address: string | null,
): BusinessRow | undefined {
  // `IS ?` instead of `= ?`: in SQLite `NULL = NULL` is never true, while `IS`
  // also matches a NULL bind to a NULL column and acts like `=` for text.
  return statement(db, `SELECT * FROM businesses WHERE name_norm = ? AND address IS ?`)
    .get(nameNorm, address) as BusinessRow | undefined;
}

export function getBusinessById(db: Database.Database, id: number): BusinessRow | undefined {
  return statement(db, `SELECT * FROM businesses WHERE id = ?`).get(id) as BusinessRow | undefined;
}

/** Mark a business as a client (`true`) or back to a prospect (`false`). Returns false if the id does not exist. */
export function setBusinessIsClient(db: Database.Database, id: number, isClient: boolean): boolean {
  const result = statement(db, `UPDATE businesses SET is_client = ? WHERE id = ?`).run(isClient ? 1 : 0, id);
  return result.changes > 0;
}

/** Every business with exactly this normalized name (the same name can exist in several areas). */
export function findBusinessesByNameNorm(db: Database.Database, nameNorm: string): BusinessRow[] {
  return statement(db, `SELECT * FROM businesses WHERE name_norm = ? ORDER BY area, id`).all(nameNorm) as BusinessRow[];
}

export interface ListBusinessesFilter {
  vertical?: string;
  area?: string;
  websiteVerdict?: string;
}

export function listBusinesses(
  db: Database.Database,
  filter: ListBusinessesFilter = {},
): BusinessRow[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.vertical) {
    clauses.push("vertical = ?");
    params.push(filter.vertical);
  }
  if (filter.area) {
    clauses.push("area = ?");
    params.push(filter.area);
  }
  if (filter.websiteVerdict) {
    clauses.push("website_verdict = ?");
    params.push(filter.websiteVerdict);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return statement(db, `SELECT * FROM businesses ${where} ORDER BY area, name`)
    .all(...params) as BusinessRow[];
}

export interface ProspectFilter {
  vertical: string;
  area?: string;
  /** Verdicts to include, e.g. ["NONE"] or ["NONE", "MAYBE"]. */
  verdicts: string[];
  /** Also include rows whose verdict is still NULL (never checked). */
  includeUnchecked?: boolean;
}

export interface ProspectRow extends BusinessRow {
  /** How many `business_sources` rows the business has. */
  sources_count: number;
}

/** Prospects only (`is_client = 0`) matching the filter, with their source count; by area, then name. */
export function listProspects(db: Database.Database, filter: ProspectFilter): ProspectRow[] {
  const verdictMarks = filter.verdicts.map(() => "?").join(", ");
  const verdictClause = filter.includeUnchecked
    ? `(b.website_verdict IN (${verdictMarks}) OR b.website_verdict IS NULL)`
    : `b.website_verdict IN (${verdictMarks})`;
  const clauses = ["b.is_client = 0", "b.vertical = ?", verdictClause];
  const params: unknown[] = [filter.vertical, ...filter.verdicts];
  if (filter.area) {
    clauses.push("b.area = ?");
    params.push(filter.area);
  }
  return statement(
    db,
    `SELECT b.*, (SELECT COUNT(*) FROM business_sources s WHERE s.business_id = b.id) AS sources_count
     FROM businesses b WHERE ${clauses.join(" AND ")} ORDER BY b.area, b.name`,
  ).all(...params) as ProspectRow[];
}

// --- business_sources ---

export interface BusinessSourceRow {
  id: number;
  business_id: number;
  source: string;
  url: string | null;
  handle: string | null;
  followers: number | null;
  raw_json: string | null;
  scraped_at: string;
}

export interface UpsertBusinessSourceInput {
  businessId: number;
  source: string;
  url?: string | null;
  handle?: string | null;
  followers?: number | null;
  rawJson?: unknown;
  scrapedAt?: string;
}

/** Idempotent upsert keyed by `(businessId, source)` — re-scraping the same
 * source for the same business replaces its row rather than duplicating it. */
export function upsertBusinessSource(
  db: Database.Database,
  input: UpsertBusinessSourceInput,
): number {
  const scrapedAt = input.scrapedAt ?? new Date().toISOString();
  const rawJson = input.rawJson === undefined ? null : JSON.stringify(input.rawJson);
  const result = statement(db,
      `INSERT INTO business_sources (business_id, source, url, handle, followers, raw_json, scraped_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (business_id, source) DO UPDATE SET
         url = excluded.url, handle = excluded.handle, followers = excluded.followers,
         raw_json = excluded.raw_json, scraped_at = excluded.scraped_at`,
    )
    .run(
      input.businessId,
      input.source,
      input.url ?? null,
      input.handle ?? null,
      input.followers ?? null,
      rawJson,
      scrapedAt,
    );
  return Number(result.lastInsertRowid);
}

export function listBusinessSources(
  db: Database.Database,
  businessId: number,
): BusinessSourceRow[] {
  return statement(db, `SELECT * FROM business_sources WHERE business_id = ? ORDER BY source`)
    .all(businessId) as BusinessSourceRow[];
}

// --- business_media ---

export interface BusinessMediaRow {
  id: number;
  business_id: number;
  source: string;
  kind: string;
  file_path: string;
  phash: string | null;
  scraped_at: string;
}

export interface InsertBusinessMediaInput {
  businessId: number;
  source: string;
  kind: string;
  filePath: string;
  phash?: string | null;
  scrapedAt?: string;
}

export function insertBusinessMedia(
  db: Database.Database,
  input: InsertBusinessMediaInput,
): number {
  const result = statement(db,
      `INSERT INTO business_media (business_id, source, kind, file_path, phash, scraped_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.businessId,
      input.source,
      input.kind,
      input.filePath,
      input.phash ?? null,
      input.scrapedAt ?? new Date().toISOString(),
    );
  return Number(result.lastInsertRowid);
}

export function listBusinessMedia(db: Database.Database, businessId: number): BusinessMediaRow[] {
  return statement(db, `SELECT * FROM business_media WHERE business_id = ? ORDER BY id`)
    .all(businessId) as BusinessMediaRow[];
}

// --- catalog_items ---

export interface CatalogItemRow {
  id: number;
  business_id: number;
  vertical: string;
  slug: string;
  category: string | null;
  name: string;
  name_en: string | null;
  description: string | null;
  description_en: string | null;
  price: number | null;
  price_label: string | null;
  photo_path: string | null;
  duration: number | null;
  icon_path: string | null;
  source: string;
  scraped_at: string;
}

export interface UpsertCatalogItemInput {
  businessId: number;
  vertical: string;
  slug: string;
  category?: string | null;
  name: string;
  nameEn?: string | null;
  description?: string | null;
  descriptionEn?: string | null;
  price?: number | null;
  priceLabel?: string | null;
  photoPath?: string | null;
  duration?: number | null;
  iconPath?: string | null;
  source: string;
  scrapedAt?: string;
}

/** Idempotent upsert keyed by `(businessId, slug)`. */
export function upsertCatalogItem(db: Database.Database, input: UpsertCatalogItemInput): number {
  const scrapedAt = input.scrapedAt ?? new Date().toISOString();
  const result = statement(db,
      `INSERT INTO catalog_items (
         business_id, vertical, slug, category, name, name_en, description, description_en,
         price, price_label, photo_path, duration, icon_path, source, scraped_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (business_id, slug) DO UPDATE SET
         category = excluded.category, name = excluded.name, name_en = excluded.name_en,
         description = excluded.description, description_en = excluded.description_en,
         price = excluded.price, price_label = excluded.price_label, photo_path = excluded.photo_path,
         duration = excluded.duration, icon_path = excluded.icon_path,
         source = excluded.source, scraped_at = excluded.scraped_at`,
    )
    .run(
      input.businessId,
      input.vertical,
      input.slug,
      input.category ?? null,
      input.name,
      input.nameEn ?? null,
      input.description ?? null,
      input.descriptionEn ?? null,
      input.price ?? null,
      input.priceLabel ?? null,
      input.photoPath ?? null,
      input.duration ?? null,
      input.iconPath ?? null,
      input.source,
      scrapedAt,
    );
  return Number(result.lastInsertRowid);
}

export function listCatalogItems(db: Database.Database, businessId: number): CatalogItemRow[] {
  return statement(db, `SELECT * FROM catalog_items WHERE business_id = ? ORDER BY category, name`)
    .all(businessId) as CatalogItemRow[];
}

// --- scrape_jobs ---

export interface ScrapeJobRow {
  id: number;
  target: string;
  source: string;
  status: string;
  attempts: number;
  next_run_at: string;
  last_error: string | null;
}

export interface EnqueueScrapeJobInput {
  target: string;
  source: string;
  nextRunAt?: string;
}

export interface EnqueueScrapeJobResult {
  id: number;
  /** `false` when the same (source, target) was already pending — no new row. */
  created: boolean;
}

/** Idempotent while a job is pending: enqueueing the same (source, target)
 * twice returns the existing row instead of scraping the business twice. */
export function enqueueScrapeJob(db: Database.Database, input: EnqueueScrapeJobInput): EnqueueScrapeJobResult {
  const result = statement(db,
      `INSERT INTO scrape_jobs (target, source, status, attempts, next_run_at) VALUES (?, ?, 'pending', 0, ?)
       ON CONFLICT (source, target) WHERE status = 'pending' DO NOTHING`,
    )
    .run(input.target, input.source, input.nextRunAt ?? new Date().toISOString());
  if (result.changes > 0) {
    return { id: Number(result.lastInsertRowid), created: true };
  }

  const existing = statement(db,
      `SELECT id FROM scrape_jobs WHERE source = ? AND target = ? AND status = 'pending'`,
    )
    .get(input.source, input.target) as { id: number };
  return { id: existing.id, created: false };
}

/** The oldest due `pending` job, if any — `worker.ts` (p02-07) drains these
 * one at a time. */
export function nextScrapeJob(
  db: Database.Database,
  now: string = new Date().toISOString(),
): ScrapeJobRow | undefined {
  return statement(db,
      `SELECT * FROM scrape_jobs WHERE status = 'pending' AND next_run_at <= ? ORDER BY next_run_at LIMIT 1`,
    )
    .get(now) as ScrapeJobRow | undefined;
}

export function markScrapeJobStatus(
  db: Database.Database,
  id: number,
  status: string,
  error: string | null = null,
): void {
  statement(db, `UPDATE scrape_jobs SET status = ?, attempts = attempts + 1, last_error = ? WHERE id = ?`).run(
    status,
    error,
    id,
  );
}

/** Move a job that was never tried (its source's circuit breaker is open) to
 * a later `next_run_at` — unlike `rescheduleScrapeJob` it does not count an
 * attempt, so waiting out a cooldown never uses up the job's retry budget. */
export function postponeScrapeJob(db: Database.Database, id: number, nextRunAt: string, reason: string): void {
  statement(db,
    `UPDATE scrape_jobs SET status = 'pending', last_error = ?, next_run_at = ? WHERE id = ?`,
  ).run(reason, nextRunAt, id);
}

/** Put a job back to `pending` at a new `next_run_at` after a failed
 * attempt (backoff) — `markScrapeJobStatus` alone can't reschedule since it
 * never touches `next_run_at`. */
export function rescheduleScrapeJob(
  db: Database.Database,
  id: number,
  nextRunAt: string,
  error: string | null,
): void {
  statement(db,
    `UPDATE scrape_jobs SET status = 'pending', attempts = attempts + 1, last_error = ?, next_run_at = ? WHERE id = ?`,
  ).run(error, nextRunAt, id);
}
