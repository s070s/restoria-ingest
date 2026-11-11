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
 * target without one is visited live. `capturedAt` (ISO 8601) is when the capture was made: Google prints
 * "2 months ago", which only means something counted from that moment. A manual capture must carry it; a live
 * visit defaults to now.
 */
export interface GoogleReviewsTarget {
  profileUrl: string;
  manualCapture?: string;
  capturedAt?: string;
}

/** The long-documented class names of Google's reviews panel; re-verify against a real capture. */
const REVIEW_CLASS = { author: "d4r55", date: "rsqaWe", text: "wiI7pd", average: "fontDisplayLarge" } as const;

const REVIEW_CARD_MARKER = "data-review-id=";

/**
 * Splits a page into its head (everything before the first review card) and one chunk per card. A card starts
 * at the `<tag` that holds a `data-review-id=` attribute. Found with `indexOf` and one backward walk per
 * marker, never past the previous card, so the work stays linear on a page of unfinished tags (a regex
 * lookahead for this was quadratic). A marker whose id is the current card's own (Google's "More" button
 * inside a review repeats it) belongs to that card and does not start a new one.
 */
function splitReviewCards(html: string): { head: string; cards: string[] } {
  const cardStarts: number[] = [];
  let currentCardId: string | null = null;
  let searchFrom = 0;
  for (let marker = html.indexOf(REVIEW_CARD_MARKER); marker !== -1; marker = html.indexOf(REVIEW_CARD_MARKER, searchFrom)) {
    // Each walk stops at the previous card and the previous marker, so the walks together cover the page once.
    const earliestStart = Math.max((cardStarts.at(-1) ?? -1) + 1, searchFrom);
    searchFrom = marker + REVIEW_CARD_MARKER.length;
    let tagStart = marker - 1;
    while (tagStart >= earliestStart && html[tagStart] !== "<" && html[tagStart] !== ">") tagStart--;
    const isAttributeOfATag = tagStart >= earliestStart && html[tagStart] === "<" && /[a-z]/i.test(html[tagStart + 1] ?? "") && /\s/.test(html[marker - 1] ?? "");
    if (!isAttributeOfATag) continue;
    const cardId = readAttributeValue(html, searchFrom);
    if (cardId === currentCardId) continue;
    currentCardId = cardId;
    cardStarts.push(tagStart);
  }
  const head = html.slice(0, cardStarts[0] ?? html.length);
  const cards = cardStarts.map((start, index) => html.slice(start, cardStarts[index + 1] ?? html.length));
  return { head, cards };
}

const MAX_ATTRIBUTE_VALUE_LENGTH = 200;

/** The value of the attribute whose `=` ends just before `position`: quoted or bare, read within a short window. */
function readAttributeValue(html: string, position: number): string {
  const window = html.slice(position, position + MAX_ATTRIBUTE_VALUE_LENGTH);
  const match = /^(?:"([^"]*)"|'([^']*)'|([^\s>"']*))/.exec(window);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
}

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
  return decodeEntities(fragment.replace(/<[^<>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/**
 * The text of the first element carrying `className`, or "" when there is none or it never closes. The element
 * ends at its own matching closing tag: a nested tag of the same name (a `<span>` inside the review's `<span>`)
 * opens one more level instead of ending the text early.
 */
function textOfClass(html: string, className: string): string {
  const classMatch = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"`).exec(html);
  if (!classMatch) return "";
  const tagStart = html.lastIndexOf("<", classMatch.index);
  const tagEnd = html.indexOf(">", classMatch.index);
  const tagName = /^<([a-z][a-z0-9]*)/i.exec(html.slice(tagStart, tagStart + 20))?.[1].toLowerCase();
  if (tagStart === -1 || tagEnd === -1 || !tagName) return "";

  const anyTag = /<(\/?)([a-z][a-z0-9]*)\b[^<>]*>/gi;
  anyTag.lastIndex = tagEnd + 1;
  let depth = 1;
  for (let tag = anyTag.exec(html); tag !== null; tag = anyTag.exec(html)) {
    if (tag[2].toLowerCase() !== tagName) continue;
    const isSelfClosing = tag[0].endsWith("/>");
    if (tag[1] === "/") depth--;
    else if (!isSelfClosing) depth++;
    if (depth === 0) return htmlToText(html.slice(tagEnd + 1, tag.index));
  }
  return "";
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const DAYS_PER_WEEK = 7;
const MONTHS_PER_YEAR = 12;

type RelativeUnit = "day" | "week" | "month" | "year";

const ENGLISH_UNITS: Record<string, RelativeUnit> = { day: "day", week: "week", month: "month", year: "year" };

/** Greek unit words by their accent-free stem: ημέρα/μέρες, εβδομάδα, μήνας, χρόνος/χρόνια, έτος/έτη. */
const GREEK_UNIT_STEMS: [RegExp, RelativeUnit][] = [
  [/^(ημερ|μερ)/, "day"],
  [/^εβδομαδ/, "week"],
  [/^μην/, "month"],
  [/^(χρον|ετος$|ετη$)/, "year"],
];

/** "one" in the forms Google prints ("a month ago", "πριν από έναν μήνα", "μία εβδομάδα"), accents removed. */
const ONE_WORDS = new Set(["a", "an", "one", "εναν", "ενα", "μια", "μιαν"]);

function withoutAccents(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function relativeAmount(word: string): number | null {
  if (/^\d+$/.test(word)) return Number.parseInt(word, 10);
  return ONE_WORDS.has(word) ? 1 : null;
}

/** Whole-phrase days: "yesterday" and "today" in both languages, accents removed. */
const DAYS_AGO_BY_WORD: Record<string, number> = { yesterday: 1, today: 0, χθες: 1, εχθες: 1, σημερα: 0 };

/** The "Edited" / "Επεξεργάστηκε" label Google puts before a date it changed; the date after it is what counts. */
const EDITED_LABEL = /^(?:edited|επεξεργαστηκε) /;

/** `{ amount, unit }` of "2 months ago" / "πριν από 2 μήνες" / "yesterday", or null for any other text. */
function parseRelativeDate(text: string): { amount: number; unit: RelativeUnit } | null {
  const phrase = withoutAccents(text).toLowerCase().replace(/\s+/g, " ").trim().replace(EDITED_LABEL, "");
  if (Object.hasOwn(DAYS_AGO_BY_WORD, phrase)) return { amount: DAYS_AGO_BY_WORD[phrase], unit: "day" };
  const english = /^(\S+) (day|week|month|year)s? ago$/.exec(phrase);
  if (english) {
    const amount = relativeAmount(english[1]);
    return amount === null ? null : { amount, unit: ENGLISH_UNITS[english[2]] };
  }
  const greek = /^πριν απο (\S+) (\S+)$/.exec(phrase);
  if (!greek) return null;
  const amount = relativeAmount(greek[1]);
  const unit = GREEK_UNIT_STEMS.find(([stem]) => stem.test(greek[2]))?.[1];
  return amount === null || !unit ? null : { amount, unit };
}

/**
 * `MM/YYYY` of the moment `amount` days, weeks or months before `capturedAt` in UTC, or just `YYYY` for years
 * ("a year ago" holds no month, and inventing one would drift with every capture). Null when `capturedAt` is
 * not a date.
 */
function monthYearBefore(capturedAt: string, amount: number, unit: RelativeUnit): string | null {
  const captured = new Date(capturedAt);
  if (Number.isNaN(captured.getTime())) return null;
  let year = captured.getUTCFullYear();
  if (unit === "year") return String(year - amount);
  let monthIndex = captured.getUTCMonth();
  if (unit === "day" || unit === "week") {
    const days = unit === "week" ? amount * DAYS_PER_WEEK : amount;
    const then = new Date(captured.getTime() - days * DAY_IN_MS);
    year = then.getUTCFullYear();
    monthIndex = then.getUTCMonth();
  } else {
    // Whole months only, so a 31st never overflows into the wrong month.
    const monthCount = year * MONTHS_PER_YEAR + monthIndex - amount;
    year = Math.floor(monthCount / MONTHS_PER_YEAR);
    monthIndex = monthCount - year * MONTHS_PER_YEAR;
  }
  return `${String(monthIndex + 1).padStart(2, "0")}/${year}`;
}

/** A date a person typed or Google printed in full: `12/08/2026`, `08/2026`, `2026` (a year) or `2026-08-12`. */
const ABSOLUTE_DATE = /^(?:(?:\d{1,2}\/)?\d{1,2}\/\d{4}|\d{4}(?:-\d{2}(?:-\d{2})?)?)$/;

/**
 * A review's date as a fixed text. Google's relative phrases ("πριν από 2 μήνες", "3 weeks ago") go stale the
 * day after the capture and would break the engine's duplicate key (author + date + text), so they become
 * `MM/YYYY` (`YYYY` for years) counted from `capturedAt` in UTC. An absolute date stays as it is; any other text becomes ""
 * (the engine's "no date").
 */
function toFixedReviewDate(originalDate: string, capturedAt: string): string {
  const text = originalDate.trim();
  if (ABSOLUTE_DATE.test(text)) return text;
  const relative = parseRelativeDate(text);
  return (relative && monthYearBefore(capturedAt, relative.amount, relative.unit)) || "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  capturedAt: string,
): RatingScrape["reviews"][number] | null {
  const { author, stars, text } = raw;
  if (!author || !text || stars === null || !(stars >= 1 && stars <= MAX_STARS)) return null;
  return {
    author,
    stars,
    text,
    originalDate: toFixedReviewDate(raw.originalDate, capturedAt),
    sourceUrl: raw.sourceUrl || profileUrl,
    source: REVIEW_SOURCE_LABEL,
  };
}

function parseReviewCard(card: string, profileUrl: string, capturedAt: string): RatingScrape["reviews"][number] | null {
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
    capturedAt,
  );
}

function parseHtmlCapture(html: string, profileUrl: string, capturedAt: string): RatingScrape | null {
  const { head, cards } = splitReviewCards(html);
  const average = parseAverage(new RegExp(`class="[^"]*\\b${REVIEW_CLASS.average}\\b[^"]*"[^<>]*>\\s*([\\d.,]+)`).exec(head)?.[1]);
  const count = parseCount(/(?<![\d.,])(\d[\d.,]*)\s*(?:reviews?|κριτικές|κριτική|αξιολογήσεις)/i.exec(head)?.[1]);
  if (average === null || count === null) return null;
  const reviews = cards.flatMap((card) => parseReviewCard(card, profileUrl, capturedAt) ?? []);
  return { average, count, reviews };
}

function parseJsonCapture(json: string, profileUrl: string, capturedAt: string): RatingScrape | null {
  let data: { average?: unknown; count?: unknown; reviews?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const average = typeof data.average === "number" ? parseAverage(String(data.average)) : null;
  const count = typeof data.count === "number" && Number.isInteger(data.count) && data.count >= 0 ? data.count : null;
  if (average === null || count === null) return null;
  const rawReviews = Array.isArray(data.reviews) ? data.reviews.filter(isPlainObject) : [];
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
      capturedAt,
    );
    return review ?? [];
  });
  return { average, count, reviews };
}

/**
 * Pure parser of a reviews capture (page HTML, or the hand-made JSON of `GoogleReviewsTarget`) into the
 * site's `RatingScrape`. Returns null when the capture holds no rating (a consent wall, an empty page,
 * broken JSON). Reviews with no author, no text or stars outside 1–5 are left out — the site would refuse
 * them. A review with no link of its own points at `profileUrl`. Never throws, whatever the JSON holds.
 * Relative review dates ("2 months ago") are turned into `MM/YYYY` counted from `capturedAt` (ISO 8601, UTC).
 */
export function parseGoogleReviews(capture: string, profileUrl: string, capturedAt: string): RatingScrape | null {
  const trimmed = capture.trim();
  return trimmed.startsWith("{")
    ? parseJsonCapture(trimmed, profileUrl, capturedAt)
    : parseHtmlCapture(trimmed, profileUrl, capturedAt);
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
  const capturedAt = target.capturedAt ?? new Date().toISOString();
  return requireRating(parseGoogleReviews(await page.content(), target.profileUrl, capturedAt), target.profileUrl);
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
        // A relative date ("2 months ago") counted from today instead of from the day of the capture would be wrong.
        if (!target.capturedAt) throw new Error(`a manual Google capture needs its capturedAt date (${target.profileUrl})`);
        if (Number.isNaN(Date.parse(target.capturedAt))) {
          throw new Error(`the capturedAt date of a manual Google capture is not a valid date: ${target.capturedAt} (${target.profileUrl})`);
        }
        return requireRating(parseGoogleReviews(target.manualCapture, target.profileUrl, target.capturedAt), target.profileUrl);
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
