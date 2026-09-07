/**
 * Heuristics shared by more than one adapter (plan 02 §3) — kept out of
 * any single adapter file. The website-verdict classifier itself now
 * lives in `core/detect-website.ts` (p02-08 — it's consumed outside the
 * adapters too); re-exported here so existing adapter imports don't need
 * to change.
 */

export { classifyWebsiteCandidate } from "../core/detect-website.js";
export type { WebsiteCandidateVerdict } from "../core/detect-website.js";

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
