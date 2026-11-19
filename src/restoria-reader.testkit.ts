/**
 * Test helper: runs Restoria's own quick-start reader and field catalogue (`tools/restoria-reader.mjs`, started with
 * Restoria's tsx and tsconfig) so a test of this repo can check a file against the real thing. The Restoria checkout is
 * the folder `RESTORIA_DIR` names, else the `Restoria` folder next to this repository. A missing checkout fails the
 * test with that message: the contract tests are worthless when skipped.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const READER_SCRIPT = path.join(REPO_ROOT, "tools", "restoria-reader.mjs");
/** One run starts Restoria's TypeScript loader (a few seconds) and reads every case in it. */
const READER_TIMEOUT_MS = 180_000;

export interface ReaderCase {
  readonly name: string;
  readonly text: string;
  /** Names of photos handed to the reader with the file (a 1x1 picture each). */
  readonly photoNames?: readonly string[];
}

export interface ReaderProblem {
  readonly code: string;
  readonly severity: "refusal" | "warning";
  readonly key: string | null;
  readonly message: string;
}

export interface ReaderResult {
  readonly refused: boolean;
  readonly problems: readonly ReaderProblem[];
  readonly values: Readonly<Record<string, unknown>>;
}

export interface CatalogueFacts {
  readonly kind: string;
  readonly templateVersion: number;
  readonly maxPhotos: number;
  readonly fields: readonly { readonly key: string; readonly type: string; readonly translatable: boolean; readonly required: boolean | string; readonly maxLength: number | null }[];
}

export function restoriaDir(): string {
  const dir = process.env.RESTORIA_DIR ?? path.resolve(REPO_ROOT, "..", "Restoria");
  if (!existsSync(path.join(dir, "node_modules", "tsx", "dist", "cli.mjs"))) {
    throw new Error(`Restoria checkout not found at ${dir}: set RESTORIA_DIR to the Restoria folder (with its node_modules).`);
  }
  return dir;
}

export function runRestoriaReader(cases: readonly ReaderCase[], catalogue = false): { results: ReaderResult[]; catalogue?: CatalogueFacts } {
  const dir = restoriaDir();
  const output = execFileSync(
    process.execPath,
    [path.join(dir, "node_modules", "tsx", "dist", "cli.mjs"), "--tsconfig", path.join(dir, "tsconfig.json"), READER_SCRIPT, dir],
    { cwd: dir, input: JSON.stringify({ cases, catalogue }), encoding: "utf8", timeout: READER_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(output.trim().split("\n").pop() ?? "");
}
