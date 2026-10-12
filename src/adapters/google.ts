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
import type { CircuitBreaker, SourceQueue } from "../core/browser.js";
import { gotoGuarded, withSourceSession } from "../core/browser.js";
import type { Vertical } from "../core/canonical.js";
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

export function createGoogleAdapter(options: CreateGoogleAdapterOptions): SourceAdapter {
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
