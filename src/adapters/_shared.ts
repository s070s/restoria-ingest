/**
 * Heuristics shared by more than one adapter (plan 02 §3/§6) — kept out of
 * any single adapter file so `google.ts`'s own website-field check and
 * `instagram.ts`/`facebook.ts`/`tiktok.ts`'s link-in-bio check apply the
 * exact same "is this an aggregator or a real owned domain" judgment,
 * rather than three slightly different reimplementations drifting apart.
 */

import type { WebsiteVerdict } from "../core/canonical.js";

/**
 * Hosts that are never a business's *own* website, no matter which source
 * reports them as "the website" (plan 02 §6): delivery aggregators, social
 * profiles, link-in-bio tools, and Google's own free site builder
 * (`business.site`) and short-link domains. Re-verify this list stays
 * current per plan 02 §9 — aggregators rename/relaunch.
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
 * social bio link, whatever a source reports as *the* site (plan 02 §6).
 * `null`/unparseable is `MAYBE`, never `NONE`: absence of a signal is not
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

/** "122K" / "3,799" / "877" -> 122000 / 3799 / 877. `null` for anything
 * that doesn't parse as a plain or K/M-suffixed count. */
export function parseCompactNumber(raw: string): number | null {
  const match = raw.trim().match(/^([\d.,]+)\s*([kKmM]?)$/);
  if (!match) return null;
  const base = Number.parseFloat(match[1].replace(/,/g, ""));
  if (Number.isNaN(base)) return null;
  const suffix = match[2].toLowerCase();
  if (suffix === "k") return Math.round(base * 1_000);
  if (suffix === "m") return Math.round(base * 1_000_000);
  return Math.round(base);
}

/**
 * Pull a follower/like/etc. count out of a social platform's public
 * `og:description`/`description` meta tag (e.g. Instagram's "122K
 * Followers, 8 Following, 3,799 Posts", Facebook's "242,790 likes ·
 * 2,306 talking about this") — no login required to read these, unlike
 * the rest of either platform.
 */
export function extractFollowerCount(metaDescription: string, keyword: string): number | null {
  const pattern = new RegExp(`([\\d.,]+\\s*[kKmM]?)\\s+${keyword}`, "i");
  const match = metaDescription.match(pattern);
  return match ? parseCompactNumber(match[1]) : null;
}

/** Read `<meta property="og:description">` (falling back to the plain
 * `<meta name="description">`) from the current page — every adapter that
 * leans on public OG tags instead of a login-gated API reads through this. */
export async function readOgDescription(page: {
  evaluate: <T>(fn: () => T) => Promise<T>;
}): Promise<string | null> {
  return page.evaluate(() => {
    const og = document.querySelector('meta[property="og:description"]');
    const fallback = document.querySelector('meta[name="description"]');
    return og?.getAttribute("content") ?? fallback?.getAttribute("content") ?? null;
  });
}

/** Read every `<script type="application/ld+json">` block on the current
 * page, parsed, dropping any that fail to parse. */
export async function readJsonLd(page: {
  evaluate: <T>(fn: () => T) => Promise<T>;
}): Promise<unknown[]> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('script[type="application/ld+json"]')]
      .map((node) => {
        try {
          return JSON.parse(node.textContent ?? "null");
        } catch {
          return null;
        }
      })
      .filter((value) => value !== null);
  });
}
