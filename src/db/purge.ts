/**
 * Retention (Owner decision 2026-10-10, pending a lawyer's check): `purge` forgets old data.
 *
 *  1. A PROSPECT (a business that is not marked `is_client = 1`) whose last scrape is older than
 *     PROSPECT_RETENTION_DAYS is deleted completely: its row, and through ON DELETE CASCADE its
 *     sources, media and catalog rows, plus its image files on disk.
 *  2. The RAW EXTRAS of every source row (clients too) older than RAW_EXTRAS_RETENTION_DAYS are
 *     cleared. "Raw extras" means the whole `business_sources.raw_json` column: the parsed scrape
 *     payload (JSON-LD blocks, follower counts, a parsed phone). Nothing that builds a site reads
 *     it. A site is built from `businesses` (name, phone, email, address, coordinates, website
 *     verdict), `business_sources.url / handle / followers / scraped_at`, `business_media`,
 *     `catalog_items` and the image files, and all of those stay.
 *
 * The caller builds a plan first (read-only), prints it, and only then applies it.
 */

import type Database from "better-sqlite3";
import { rmSync } from "node:fs";
import path from "node:path";
import { getBusinessById, inTransaction, statement, type BusinessRow } from "./queries.js";

export const PROSPECT_RETENTION_DAYS = 365;
export const RAW_EXTRAS_RETENTION_DAYS = 90;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ExpiredProspect {
  id: number;
  name: string;
  area: string;
  lastScrapeAt: string;
}

export interface PurgePlan {
  prospects: ExpiredProspect[];
  /** `business_sources` rows whose raw_json will be cleared (rows of deleted prospects are not counted). */
  rawExtrasSourceIds: number[];
  /** Image files, as stored in the database, that belong to the prospects to delete. */
  imageFiles: string[];
}

export interface PurgeResult {
  prospectsDeleted: number;
  rawExtrasCleared: number;
  imageFilesDeleted: number;
  /** Image files or folders that could not be removed (outside the media folder, or an error). */
  skippedPaths: string[];
}

function cutoffIso(now: Date, retentionDays: number): string {
  return new Date(now.getTime() - retentionDays * MILLISECONDS_PER_DAY).toISOString();
}

/** The last scrape is the newest of the business's own last_seen_at and any of its sources' scraped_at. */
const EXPIRED_PROSPECTS_SQL = `
  SELECT id, name, area, lastScrapeAt FROM (
    SELECT b.id AS id, b.name AS name, b.area AS area,
           MAX(
             b.last_seen_at,
             COALESCE((SELECT MAX(s.scraped_at) FROM business_sources s WHERE s.business_id = b.id), b.last_seen_at)
           ) AS lastScrapeAt
    FROM businesses b
    WHERE b.is_client = 0
  )
  WHERE lastScrapeAt < ?
  ORDER BY lastScrapeAt, id`;

/** Read-only: what a purge run at `now` would delete. */
export function buildPurgePlan(db: Database.Database, now: Date = new Date()): PurgePlan {
  const prospects = statement(db, EXPIRED_PROSPECTS_SQL).all(cutoffIso(now, PROSPECT_RETENTION_DAYS)) as ExpiredProspect[];
  const prospectIds = new Set(prospects.map((prospect) => prospect.id));

  const oldSources = statement(
    db,
    `SELECT id, business_id FROM business_sources WHERE raw_json IS NOT NULL AND scraped_at < ? ORDER BY id`,
  ).all(cutoffIso(now, RAW_EXTRAS_RETENTION_DAYS)) as { id: number; business_id: number }[];
  const rawExtrasSourceIds = oldSources.filter((row) => !prospectIds.has(row.business_id)).map((row) => row.id);

  return { prospects, rawExtrasSourceIds, imageFiles: listImageFiles(db, prospects) };
}

function listImageFiles(db: Database.Database, prospects: ExpiredProspect[]): string[] {
  const files = new Set<string>();
  for (const prospect of prospects) {
    const mediaRows = statement(db, `SELECT file_path FROM business_media WHERE business_id = ?`)
      .all(prospect.id) as { file_path: string }[];
    for (const row of mediaRows) {
      files.add(row.file_path);
    }
    const catalogRows = statement(db, `SELECT photo_path, icon_path FROM catalog_items WHERE business_id = ?`)
      .all(prospect.id) as { photo_path: string | null; icon_path: string | null }[];
    for (const row of catalogRows) {
      if (row.photo_path) files.add(row.photo_path);
      if (row.icon_path) files.add(row.icon_path);
    }
  }
  return [...files];
}

/** Read-only: the plan that forgets ONE business completely (an erasure request), whatever its age. */
export function buildPurgePlanForBusiness(db: Database.Database, business: BusinessRow): PurgePlan {
  const target: ExpiredProspect = {
    id: business.id,
    name: business.name,
    area: business.area,
    lastScrapeAt: business.last_seen_at,
  };
  return { prospects: [target], rawExtrasSourceIds: [], imageFiles: listImageFiles(db, [target]) };
}

/**
 * Apply `plan`: the database changes happen in one transaction (all or nothing); the image files
 * are removed afterwards. Only files inside `mediaRoot` are ever deleted.
 */
export function applyPurgePlan(db: Database.Database, plan: PurgePlan, mediaRoot: string): PurgeResult {
  inTransaction(db, () => {
    for (const prospect of plan.prospects) {
      statement(db, `DELETE FROM businesses WHERE id = ?`).run(prospect.id);
    }
    for (const sourceId of plan.rawExtrasSourceIds) {
      statement(db, `UPDATE business_sources SET raw_json = NULL WHERE id = ?`).run(sourceId);
    }
  });

  const files = deleteImageFiles(plan, mediaRoot);
  return {
    prospectsDeleted: plan.prospects.length,
    rawExtrasCleared: plan.rawExtrasSourceIds.length,
    imageFilesDeleted: files.deleted,
    skippedPaths: files.skipped,
  };
}

function isInsideFolder(filePath: string, folder: string): boolean {
  const relative = path.relative(path.resolve(folder), path.resolve(filePath));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function deleteImageFiles(plan: PurgePlan, mediaRoot: string): { deleted: number; skipped: string[] } {
  let deleted = 0;
  const skipped: string[] = [];
  for (const filePath of plan.imageFiles) {
    if (!isInsideFolder(filePath, mediaRoot)) {
      skipped.push(filePath);
      continue;
    }
    try {
      rmSync(filePath, { force: true }); // force: a file that is already gone is fine
      deleted += 1;
    } catch {
      skipped.push(filePath);
    }
  }
  // The per-business folder (<mediaRoot>/<businessId>/) goes too, in case other files were left in it.
  for (const prospect of plan.prospects) {
    const businessFolder = path.join(mediaRoot, String(prospect.id));
    try {
      rmSync(businessFolder, { recursive: true, force: true });
    } catch {
      skipped.push(businessFolder);
    }
  }
  return { deleted, skipped };
}

/** One text line per fact, for the console. A null `result` means a dry run ("would delete"). */
export function describePurge(plan: PurgePlan, result: PurgeResult | null): string[] {
  const verb = result ? "deleted" : "would delete";
  const clearVerb = result ? "cleared" : "would clear";
  const imageCount = result ? result.imageFilesDeleted : plan.imageFiles.length;

  const lines = [
    `${verb} ${plan.prospects.length} prospect(s) not scraped for ${PROSPECT_RETENTION_DAYS} days (clients are never purged)`,
  ];
  for (const prospect of plan.prospects) {
    lines.push(`  - #${prospect.id} ${prospect.name} (${prospect.area}), last scrape ${prospect.lastScrapeAt}`);
  }
  lines.push(`${verb} ${imageCount} image file(s) of those prospects`);
  lines.push(`${clearVerb} the raw page extras of ${plan.rawExtrasSourceIds.length} source row(s) older than ${RAW_EXTRAS_RETENTION_DAYS} days`);
  for (const skippedPath of result?.skippedPaths ?? []) {
    lines.push(`  ! could not remove ${skippedPath}`);
  }
  return lines;
}

/** The whole purge command: plan, then (unless `dryRun`) apply; returns the lines to print. */
export function runPurge(
  db: Database.Database,
  options: { dryRun: boolean; mediaRoot: string; now?: Date },
): string[] {
  const plan = buildPurgePlan(db, options.now);
  if (options.dryRun) {
    return ["dry run: nothing is deleted", ...describePurge(plan, null)];
  }
  const result = applyPurgePlan(db, plan, options.mediaRoot);
  return describePurge(plan, result);
}

/**
 * Forget ONE business completely, by id (an erasure request). Unlike the age rule this also works
 * on a business scraped yesterday. A client is refused unless `includeClient` is set, so a mistyped
 * id cannot wipe a client by accident. Returns the lines to print and whether it worked.
 */
export function runPurgeBusiness(
  db: Database.Database,
  options: { businessId: number; dryRun: boolean; includeClient: boolean; mediaRoot: string },
): { lines: string[]; ok: boolean } {
  const business = getBusinessById(db, options.businessId);
  if (!business) {
    return { lines: [`no business found with id ${options.businessId}`], ok: false };
  }
  if (business.is_client === 1 && !options.includeClient) {
    const hint = "it is a client; add --include-client to erase it anyway";
    return { lines: [`#${business.id} ${business.name} not purged: ${hint}`], ok: false };
  }

  const plan = buildPurgePlanForBusiness(db, business);
  const dryRunNote = options.dryRun ? ["dry run: nothing is deleted"] : [];
  const result = options.dryRun ? null : applyPurgePlan(db, plan, options.mediaRoot);
  const verb = result ? "deleted" : "would delete";
  const imageCount = result ? result.imageFilesDeleted : plan.imageFiles.length;
  const lines = [
    ...dryRunNote,
    `${verb} #${business.id} ${business.name} (${business.area}) with its sources, media and catalog rows`,
    `${verb} ${imageCount} image file(s)`,
  ];
  for (const skippedPath of result?.skippedPaths ?? []) {
    lines.push(`  ! could not remove ${skippedPath}`);
  }
  return { lines, ok: true };
}
