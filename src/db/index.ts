/**
 * Opens the local SQLite file every table in `schema.sql` lives in
 * (plan 02 §6). No cloud, no server — the operator's own machine.
 */

import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_PATH = fileURLToPath(new URL("./schema.sql", import.meta.url));

/**
 * Open (creating if needed) the SQLite file at `filePath` and apply
 * `schema.sql`. Every statement there is `CREATE TABLE/INDEX IF NOT
 * EXISTS`, so this is safe to call on every run, not just the first.
 */
export function openDatabase(filePath: string): Database.Database {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  return db;
}
