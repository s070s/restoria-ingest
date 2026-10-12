/**
 * Idempotency-key computation and per-field provenance merge shared by
 * every adapter (plan 02 §5/§6). The DB-level upsert-by-key semantics live
 * in `db/queries.ts`'s `upsertBusiness`; this module is the pure, DB-free
 * logic that decides *which* key a business normalizes to, and *which*
 * source wins when two of them disagree on the same field.
 */

import type { CanonicalBusiness, Sourced, WebsiteVerdict } from "./canonical.js";

/**
 * Normalize a name for dedup/lookup: diacritics stripped (Greek and Latin
 * — "Ιατρείο Παπαδόπουλος" and "ιατρειο παπαδοπουλος" must land on the same key), lowercased,
 * punctuation dropped, whitespace collapsed. Greek final-sigma (ς) is
 * unaffected — it carries no combining accent, so NFD decomposition only
 * ever strips accented vowels (ά→α, ή→η, ...) and Latin diacritics, never
 * changes which sigma form is used.
 */
const COMBINING_DIACRITICS = new RegExp("[̀-ͯ]", "g");

export function normalizeName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(COMBINING_DIACRITICS, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The dedupe key for a business (plan 02 §6): Google `place_id` when
 * known, else the normalized `(name, address, area)` slug. Two businesses
 * sharing a key are the same real-world business as far as this tool is
 * concerned.
 */
export type DedupeKey =
  | { kind: "place_id"; value: string }
  | { kind: "name_address"; value: string };

export function computeDedupeKey(input: {
  placeId?: string | null;
  name: string;
  address?: string | null;
  area: string;
}): DedupeKey {
  if (input.placeId) {
    return { kind: "place_id", value: input.placeId };
  }
  const slug = [
    normalizeName(input.name),
    normalizeName(input.address ?? ""),
    normalizeName(input.area),
  ]
    .filter(Boolean)
    .join("|");
  return { kind: "name_address", value: slug };
}

// --- upsert timestamp semantics (the DB layer applies this; kept pure/testable here) ---

export interface SeenTimestamps {
  firstSeenAt: string;
  lastSeenAt: string;
}

/** Bump `lastSeenAt` to `now`, keep the original `firstSeenAt` (plan 02
 * §6) — `existing` is `null` for a business seen for the first time. */
export function nextSeenTimestamps(existing: SeenTimestamps | null, now: string): SeenTimestamps {
  return { firstSeenAt: existing?.firstSeenAt ?? now, lastSeenAt: now };
}

/**
 * Once a business verdicts `HAS` a site, it drops out of the "no website"
 * prospect view (plan 02 §6) while its row/history is kept — this is the
 * pure predicate the hand-run prospects query (plan 02 §7 item 2) is built
 * on: a `HAS` business simply doesn't match it, never a deletion. A
 * not-yet-classified (`null`) business isn't a prospect either — it hasn't
 * earned that verdict yet.
 */
export function isProspect(websiteVerdict: WebsiteVerdict | null): boolean {
  return websiteVerdict === "NONE" || websiteVerdict === "MAYBE";
}

// --- per-field provenance merge ---

/**
 * A source-priority list — earlier entries win a field-level conflict.
 * Configurable per field kind since no one source is authoritative for
 * everything (plan 02 §5's example: Google for `phone`, another
 * source for `hours`).
 */
export type SourcePriority = string[];

/**
 * Pick between two `Sourced<T>` values for the same field: the
 * higher-priority source wins outright. If neither source appears in
 * `priority` (or they're tied), the newer scrape wins — a pragmatic
 * default rather than an error, since an adapter for a source no one has
 * ranked yet must still be usable.
 */
export function mergeSourcedField<T>(
  a: Sourced<T> | null,
  b: Sourced<T> | null,
  priority: SourcePriority,
): Sourced<T> | null {
  if (!a) return b;
  if (!b) return a;
  const rankA = priority.indexOf(a.provenance.source);
  const rankB = priority.indexOf(b.provenance.source);
  const rankedA = rankA === -1 ? Infinity : rankA;
  const rankedB = rankB === -1 ? Infinity : rankB;
  if (rankedA !== rankedB) return rankedA < rankedB ? a : b;
  return a.provenance.scrapedAt >= b.provenance.scrapedAt ? a : b;
}

/**
 * Merge every shared, provenance-carrying scalar field of two partial
 * `CanonicalBusiness` records using one priority list. Vertical-tagged
 * `catalog` fields are NOT merged here — a doctor's service list is unioned/deduped by slug directly against
 * `db/queries.ts`'s `upsertCatalogItem` (already idempotent per item), not
 * folded field-by-field like a scalar.
 */
export function mergeCanonicalFields(
  a: Pick<CanonicalBusiness, "coords" | "phone" | "email" | "address">,
  b: Pick<CanonicalBusiness, "coords" | "phone" | "email" | "address">,
  priority: SourcePriority,
): Pick<CanonicalBusiness, "coords" | "phone" | "email" | "address"> {
  return {
    coords: mergeSourcedField(a.coords, b.coords, priority),
    phone: mergeSourcedField(a.phone, b.phone, priority),
    email: mergeSourcedField(a.email, b.email, priority),
    address: mergeSourcedField(a.address, b.address, priority),
  };
}
