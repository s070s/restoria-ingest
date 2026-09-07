/**
 * Shared adapter interface every `src/adapters/*.ts` source implements
 * (plan 02 §4/§9.1). Adapters only ever produce raw, per-source data —
 * merging several `SourceRecord`s into one `CanonicalBusiness` (plan 02 §5)
 * is the caller's job, since only the caller sees every source at once.
 */

import type { CanonicalBusiness, Vertical, WebsiteVerdict } from "./canonical.js";

export interface Location {
  area: string;
  city: string;
}

/**
 * A candidate found by `discover()` — enough to `scrape()` or
 * `detectWebsite()` it later without re-running discovery.
 */
export interface CandidateRef {
  source: string;
  vertical: Vertical;
  /** The source's own id for this business (Google `place_id`, an e-food
   * restaurant slug, a doctoranytime profile id, ...). */
  externalId: string;
  name: string;
  area: string;
  profileUrl: string;
}

/**
 * One source's raw scrape of a single business. `fields` is whatever
 * `CanonicalBusiness` fields this source can fill in — never the full
 * record, since no single source has everything.
 */
export interface SourceRecord {
  ref: CandidateRef;
  scrapedAt: string;
  /** The untouched payload as scraped, for replay/debugging and for
   * `business_sources.raw_json`. */
  raw: Record<string, unknown>;
  fields: Partial<CanonicalBusiness>;
}

export interface WebsiteVerdictResult {
  verdict: WebsiteVerdict;
  websiteUrl: string | null;
  /** Human-readable justification (e.g. "google website field is an efood
   * link"), stored for the operator to audit false NONE/HAS calls. */
  reason: string;
}

/** Shared contract every `src/adapters/*.ts` source implements (plan 02 §4). */
export interface SourceAdapter {
  /** This adapter's source name, e.g. "efood", "google", "doctoranytime". */
  readonly source: string;
  discover(location: Location, vertical: Vertical): Promise<CandidateRef[]>;
  scrape(ref: CandidateRef): Promise<SourceRecord>;
  detectWebsite(ref: CandidateRef): Promise<WebsiteVerdictResult>;
}
