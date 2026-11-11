/**
 * Google Maps/Search adapter (plan 02 §3): the primary discovery + verdict
 * source for BOTH verticals, and the source of the `googleMaps` presence
 * link.
 *
 * Honesty note (plan 02 §9): this tool's own research session could not
 * get past Google's EU consent wall while checking live DOM structure —
 * accepting that wall automatically is outside what an unattended scraper
 * should do (see `README.md`'s pacing/safety principles), so the selectors
 * below are informed by Google's long-documented `data-attrid`
 * knowledge-panel convention rather than a fresh capture. **Re-verify
 * against a real, consented session before relying on this beyond fixture
 * tests**, and treat the manual-capture fallback as this source's PRIMARY
 * path, not a backstop — Google is both the most valuable and the most
 * volatile/anti-bot source here.
 */

import type { Page } from "playwright";
import type { CircuitBreaker, GotoGuard, SourceQueue } from "../core/browser.js";
import { gotoGuarded, withSourceSession } from "../core/browser.js";
import type { RatingScrape, Vertical } from "../core/canonical.js";
import type {
  CandidateRef,
  Location,
  SourceAdapter,
  SourceRecord,
  WebsiteVerdictResult,
} from "../core/SourceAdapter.js";
import { classifyWebsiteCandidate } from "./_shared.js";

export const SOURCE = "google";

export interface GooglePlaceFields {
  name: string | null;
  phone: string | null;
  websiteUrl: string | null;
  googleMapsUrl: string | null;
  lat: number | null;
  lng: number | null;
}

/**
 * Extract a Google knowledge-panel's business facts from the current page —
 * the `data-attrid` hooks Google has used for this panel for years:
 * `title` for the name, an attrid containing `phone` for the phone number,
 * `kc:/local:third party url` for the "website" field Google shows (which
 * may itself be an aggregator link, hence `classifyWebsiteCandidate`), and
 * a `/maps/place/` anchor for the `googleMaps` profile link + coordinates.
 */
export async function extractGooglePlaceFields(
  page: Pick<Page, "evaluate">,
): Promise<GooglePlaceFields> {
  // `evaluate`'s callback is serialized to source text and run inside the
  // page — it must not reference any named local helper (`const f = ... `
  // or `function f() {}`): tsx's esbuild transform wraps those in a
  // `__name(...)` call that only exists in the surrounding Node module,
  // so the reference dangles once Playwright ships just this function's
  // source into the browser. Keep this callback to a single raw-DOM-read
  // object literal; do any trimming/parsing below, back in Node.
  const raw = await page.evaluate(() => ({
    name: document.querySelector('[data-attrid="title"]')?.textContent ?? null,
    phone: document.querySelector('[data-attrid*="phone"]')?.textContent ?? null,
    websiteHref:
      document.querySelector<HTMLAnchorElement>(
        '[data-attrid="kc:/local:third party url"] a, a[data-attrid="kc:/local:third party url"]',
      )?.href ?? null,
    mapsHref: document.querySelector<HTMLAnchorElement>('a[href*="/maps/place/"]')?.href ?? null,
  }));

  const coordMatch = raw.mapsHref?.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);

  return {
    name: raw.name?.trim() || null,
    phone: raw.phone?.trim() || null,
    websiteUrl: raw.websiteHref,
    googleMapsUrl: raw.mapsHref,
    lat: coordMatch ? Number.parseFloat(coordMatch[1]) : null,
    lng: coordMatch ? Number.parseFloat(coordMatch[2]) : null,
  };
}

// --- reviews (plan 04 §2, RS-p04-01) ---

/** The platform label every review from this adapter carries (the site's `FeaturedReview.source`). */
export const REVIEW_SOURCE_LABEL = "Google";

const MAX_STARS = 5;

/**
 * What `scrapeReviews` needs. `manualCapture` is the page's HTML saved by hand from a real, consented
 * browser session — or a small JSON file `{ average, count, reviews: [{ author, stars, text, originalDate,
 * sourceUrl? }] }` typed from it. It is the PRIMARY path (see the docblock at the top of this file); only a
 * target without one is visited live.
 */
export interface GoogleReviewsTarget {
  profileUrl: string;
  manualCapture?: string;
}

/** The long-documented class names of Google's reviews panel; re-verify against a real capture. */
const REVIEW_CLASS = { author: "d4r55", date: "rsqaWe", text: "wiI7pd", average: "fontDisplayLarge" } as const;

/** One review card starts at its `data-review-id` attribute. */
const REVIEW_CARD_SPLIT = /(?=<[a-z]+[^>]*\sdata-review-id=)/;

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function htmlToText(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** The text of the first element carrying `className`, or "" when there is none. */
function textOfClass(html: string, className: string): string {
  const match = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"[^>]*>([\\s\\S]*?)</(?:div|span)>`).exec(html);
  return match ? htmlToText(match[1]) : "";
}

/** A rating figure in Google's Greek (`4,7`) or English (`4.7`) notation, or null. */
function parseAverage(figure: string | undefined): number | null {
  const average = Number.parseFloat((figure ?? "").replace(",", "."));
  return Number.isFinite(average) && average >= 0 && average <= MAX_STARS ? average : null;
}

/** A review count such as `1.234` or `1,234` (thousands separators dropped), or null. */
function parseCount(figure: string | undefined): number | null {
  const count = Number.parseInt((figure ?? "").replace(/[.,\s]/g, ""), 10);
  return Number.isFinite(count) ? count : null;
}

/** The first review of the engine's shape out of one raw card, or null when it is unusable (no author, stars or text). */
function toReview(
  raw: { author: string; stars: number | null; text: string; originalDate: string; sourceUrl: string },
  profileUrl: string,
): RatingScrape["reviews"][number] | null {
  const { author, stars, text } = raw;
  if (!author || !text || stars === null || !(stars >= 1 && stars <= MAX_STARS)) return null;
  return {
    author,
    stars,
    text,
    originalDate: raw.originalDate,
    sourceUrl: raw.sourceUrl || profileUrl,
    source: REVIEW_SOURCE_LABEL,
  };
}

function parseReviewCard(card: string, profileUrl: string): RatingScrape["reviews"][number] | null {
  const starsMatch = /aria-label="(\d(?:[.,]\d)?)\s*(?:stars?|αστέρ)/i.exec(card);
  const linkMatch = /href="([^"]*\/maps\/reviews\/[^"]*)"/.exec(card);
  return toReview(
    {
      author: textOfClass(card, REVIEW_CLASS.author),
      stars: starsMatch ? Number.parseFloat(starsMatch[1].replace(",", ".")) : null,
      text: textOfClass(card, REVIEW_CLASS.text),
      originalDate: textOfClass(card, REVIEW_CLASS.date),
      sourceUrl: linkMatch ? decodeEntities(linkMatch[1]) : "",
    },
    profileUrl,
  );
}

function parseHtmlCapture(html: string, profileUrl: string): RatingScrape | null {
  const [head, ...cards] = html.split(REVIEW_CARD_SPLIT);
  const average = parseAverage(new RegExp(`class="[^"]*\\b${REVIEW_CLASS.average}\\b[^"]*"[^>]*>\\s*([\\d.,]+)`).exec(head)?.[1]);
  const count = parseCount(/([\d][\d.,]*)\s*(?:reviews?|κριτικές|κριτική|αξιολογήσεις)/i.exec(head)?.[1]);
  if (average === null || count === null) return null;
  const reviews = cards.flatMap((card) => parseReviewCard(card, profileUrl) ?? []);
  return { average, count, reviews };
}

function parseJsonCapture(json: string, profileUrl: string): RatingScrape | null {
  let data: { average?: unknown; count?: unknown; reviews?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const average = typeof data.average === "number" ? parseAverage(String(data.average)) : null;
  const count = typeof data.count === "number" && Number.isInteger(data.count) && data.count >= 0 ? data.count : null;
  if (average === null || count === null) return null;
  const rawReviews: Record<string, unknown>[] = Array.isArray(data.reviews) ? data.reviews : [];
  const reviews = rawReviews.flatMap((raw) => {
    const review = toReview(
      {
        author: typeof raw.author === "string" ? raw.author.trim() : "",
        stars: typeof raw.stars === "number" ? raw.stars : null,
        text: typeof raw.text === "string" ? raw.text.trim() : "",
        originalDate: typeof raw.originalDate === "string" ? raw.originalDate : "",
        sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl : "",
      },
      profileUrl,
    );
    return review ?? [];
  });
  return { average, count, reviews };
}

/**
 * Pure parser of a reviews capture (page HTML, or the hand-made JSON of `GoogleReviewsTarget`) into the
 * site's `RatingScrape`. Returns null when the capture holds no rating (a consent wall, an empty page,
 * broken JSON). Reviews with no author, no text or stars outside 1–5 are left out — the site would refuse
 * them. A review with no link of its own points at `profileUrl`.
 */
export function parseGoogleReviews(capture: string, profileUrl: string): RatingScrape | null {
  const trimmed = capture.trim();
  return trimmed.startsWith("{") ? parseJsonCapture(trimmed, profileUrl) : parseHtmlCapture(trimmed, profileUrl);
}

function requireRating(scrape: RatingScrape | null, profileUrl: string): RatingScrape {
  if (!scrape) throw new Error(`no rating found in the Google capture for ${profileUrl}`);
  return scrape;
}

/**
 * The live fallback: visit the profile with the same block check as `scrape()` (`gotoGuarded` trips the
 * circuit breaker on a 429, a CAPTCHA or "unusual traffic"), then parse the page's HTML.
 */
export async function scrapeReviewsFromPage(
  page: Pick<Page, "goto" | "evaluate" | "content">,
  target: GoogleReviewsTarget,
  guard: GotoGuard,
): Promise<RatingScrape> {
  await gotoGuarded(page, target.profileUrl, guard);
  return requireRating(parseGoogleReviews(await page.content(), target.profileUrl), target.profileUrl);
}

export interface GoogleAdapter extends SourceAdapter {
  /** The business's Google rating and reviews, from a manual capture first, a live visit only without one. */
  scrapeReviews(target: GoogleReviewsTarget): Promise<RatingScrape>;
}

export interface CreateGoogleAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

/** The Greek search term used for `discover()`'s local-pack query. */
function discoveryQuery(vertical: Vertical, area: string): string {
  const kindByVertical: Record<Vertical, string> = { doctor: "γιατρός" };
  return `${kindByVertical[vertical]} ${area}`;
}

export function createGoogleAdapter(options: CreateGoogleAdapterOptions): GoogleAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    async discover(location: Location, vertical: Vertical): Promise<CandidateRef[]> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          const query = encodeURIComponent(discoveryQuery(vertical, location.area));
          await gotoGuarded(page, `https://www.google.com/search?q=${query}&tbm=lcl`, session);
          const raw = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/maps/place/"]')].map(
              (a) => ({
                href: a.href,
                label: a.getAttribute("aria-label") || a.textContent?.trim() || "",
              }),
            ),
          );
          return raw
            .filter((r) => r.label)
            .map((r) => ({
              source: SOURCE,
              vertical,
              externalId: r.href,
              name: r.label,
              area: location.area,
              profileUrl: r.href,
            }));
        } finally {
          await page.close();
        }
      });
    },

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const place = await extractGooglePlaceFields(page);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { ...place },
            fields: {
              name: place.name ?? ref.name,
              coords:
                place.lat !== null && place.lng !== null
                  ? { value: { lat: place.lat, lng: place.lng }, provenance: { source: SOURCE, scrapedAt } }
                  : null,
              phone: place.phone
                ? { value: place.phone, provenance: { source: SOURCE, scrapedAt } }
                : null,
              presence: place.googleMapsUrl ? { googleMaps: place.googleMapsUrl } : {},
            },
          };
        } finally {
          await page.close();
        }
      });
    },

    async scrapeReviews(target: GoogleReviewsTarget): Promise<RatingScrape> {
      // The manual capture is the primary path: no browser, no visit, so a tripped breaker does not matter.
      if (target.manualCapture !== undefined) {
        return requireRating(parseGoogleReviews(target.manualCapture, target.profileUrl), target.profileUrl);
      }
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          return await scrapeReviewsFromPage(page, target, session);
        } finally {
          await page.close();
        }
      });
    },

    async detectWebsite(ref: CandidateRef): Promise<WebsiteVerdictResult> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const place = await extractGooglePlaceFields(page);
          const { verdict, reason } = classifyWebsiteCandidate(place.websiteUrl);
          return { verdict, websiteUrl: place.websiteUrl, reason };
        } finally {
          await page.close();
        }
      });
    },
  };
}
