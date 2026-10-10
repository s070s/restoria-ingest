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
  // `db.exec`, not `db.pragma`: `pragma()` builds a throwaway statement object, and
  // on Node 24 the garbage collector can crash the process ("(env) != nullptr")
  // when it frees one at the wrong moment. `exec` creates no such object.
  // WAL + synchronous NORMAL never corrupts on a crash; a power loss may lose the
  // last transactions, which is fine for data that can simply be scraped again.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  addMissingColumns(db);
  return db;
}

/** Columns added after the first release. `CREATE TABLE IF NOT EXISTS` skips a table that already
 * exists, so a database made by an older version gets them here. */
const LATER_COLUMNS = ["ALTER TABLE businesses ADD COLUMN is_client INTEGER NOT NULL DEFAULT 0"];

function addMissingColumns(db: Database.Database): void {
  for (const alterStatement of LATER_COLUMNS) {
    try {
      db.exec(alterStatement);
    } catch (error) {
      // A new database already has the column from schema.sql; that is the expected case.
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column name/i.test(message)) throw error;
    }
  }
}

/** Refresh the query planner's statistics, then close the handle. */
export function closeDatabase(db: Database.Database): void {
  try {
    db.exec("PRAGMA optimize");
  } finally {
    db.close();
  }
}
