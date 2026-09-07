/**
 * The "does this business already have its own website?" verdict
 * heuristic (plan 02 §6): Google's `website` field, a social link-in-bio,
 * and light domain sanity, combined into `NONE` / `MAYBE` / `HAS`. Lives in
 * `core/` (not `adapters/`) because it's a pure judgment call over a URL
 * string — every adapter that surfaces a "candidate website" (`google.ts`,
 * `xrysos-odigos.ts`, `vrisko.ts`) feeds its result through here rather
 * than repeating the aggregator-domain list three times.
 *
 * Per plan 02 §6: **store only `NONE`** (surface `MAYBE`); never store
 * `HAS` — a `HAS` business isn't a prospect, it just isn't written.
 */

import type { WebsiteVerdict } from "./canonical.js";

/**
 * Hosts that are never a business's *own* website, no matter which source
 * reports them as "the website": delivery aggregators, social profiles,
 * link-in-bio tools, directory sites this tool itself scrapes, and
 * Google's own free site builder (`business.site`) and short-link domains.
 * Re-verify this list stays current per plan 02 §9 — aggregators
 * rename/relaunch.
 */
const AGGREGATOR_HOSTS = [
  "e-food.gr",
  "wolt.com",
  "instagram.com",
  "facebook.com",
  "fb.com",
  "m.me",
  "tiktok.com",
  "linktr.ee",
  "bio.link",
  "linkin.bio",
  "business.site",
  "doctoranytime.gr",
  "xo.gr",
  "vrisko.gr",
  "g.page",
  "goo.gl",
];

export interface WebsiteCandidateVerdict {
  verdict: WebsiteVerdict;
  reason: string;
}

/**
 * Classify a single "candidate website" URL — Google's `website` field, a
 * social bio link, whatever a source reports as *the* site. `null`/
 * unparseable is `MAYBE`, never `NONE`: absence of a signal is not
 * evidence of absence, and storing a false `NONE` wrongly treats a real
 * business as a prospect.
 */
export function classifyWebsiteCandidate(url: string | null | undefined): WebsiteCandidateVerdict {
  if (!url) {
    return {
      verdict: "MAYBE",
      reason: "no website field/link found — inconclusive without further signals",
    };
  }
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return { verdict: "MAYBE", reason: `"${url}" is not a parseable URL` };
  }
  const isAggregator = AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (isAggregator) {
    return {
      verdict: "NONE",
      reason: `"${host}" is an aggregator/social/builder domain, not an owned website`,
    };
  }
  return { verdict: "HAS", reason: `"${host}" is a distinct owned domain` };
}

/**
 * Combine every candidate signal a merge has collected for one business
 * into a single verdict (plan 02 §6: "combine"). The first non-`MAYBE`
 * verdict among `candidates` wins — callers should order `candidates`
 * most-authoritative first (Google's own `website` field ahead of a
 * social link-in-bio, per the plan's own source-priority framing) so a
 * confident signal is never overridden by a weaker, merely-absent one.
 */
export function combineWebsiteVerdicts(
  candidates: Array<string | null | undefined>,
): WebsiteCandidateVerdict {
  let fallback: WebsiteCandidateVerdict = {
    verdict: "MAYBE",
    reason: "no candidate website signal found",
  };
  for (const candidate of candidates) {
    const result = classifyWebsiteCandidate(candidate);
    if (result.verdict !== "MAYBE") return result;
    fallback = result;
  }
  return fallback;
}
