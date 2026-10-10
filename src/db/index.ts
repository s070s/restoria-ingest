/**
 * Opens the local SQLite file every table in `schema.sql` lives in
 * (plan 02 §6). No cloud, no server — the operator's own machine.
 */

import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = fileURLToPath(new URL("./schema.sql", import.meta.url));
/** Above SQLite's 5 s default, so `enqueue` waits for a `drain` that is mid-write
 * instead of failing with SQLITE_BUSY. */
const BUSY_TIMEOUT_MS = 15_000;

/**
 * Open (creating if needed) the SQLite file at `filePath` and apply
 * `schema.sql`. Every statement there is `CREATE TABLE/INDEX IF NOT
 * EXISTS`, so this is safe to call on every run, not just the first.
 */
export function openDatabase(filePath: string): Database.Database {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new Database(filePath, { timeout: BUSY_TIMEOUT_MS });
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // WAL + NORMAL never corrupts on a crash; a power loss may lose the last
  // transactions, which is fine for data that can simply be scraped again.
  db.pragma("synchronous = NORMAL");
  db.pragma("temp_store = MEMORY");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  return db;
}

/** Refresh the query planner's statistics, then close the handle. */
export function closeDatabase(db: Database.Database): void {
  try {
    db.pragma("optimize");
  } finally {
    db.close();
  }
}
