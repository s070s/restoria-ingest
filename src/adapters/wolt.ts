/**
 * Wolt adapter (plan 02 §3): restaurant menu/photos/hours + the `wolt`
 * presence link.
 *
 * Lower confidence than `efood.ts` (plan 02 §9 — re-verify before relying
 * on this beyond fixture tests): this session confirmed `wolt.com` calls
 * its own internal `/v1/*` endpoints (`geo_ip_approximate`, `country_list`)
 * from the front-end, but did not get to a specific venue page (Wolt gates
 * the main flow behind a delivery-address/city picker). Widely documented
 * in the scraping community — not independently re-confirmed this session
 * — is a public, unauthenticated venue-detail JSON endpoint of the shape
 * `https://consumer-api.wolt.com/v1/pages/venue/slug/<venue-slug>`. This
 * adapter targets that shape; if it 404s or moves, fall back to
 * `withSourceSession` + DOM scraping of the rendered venue page (same
 * pattern as `efood.ts`), or the manual-capture path — never guess a new
 * endpoint without re-confirming it against a live, consented session.
 */

import type { CircuitBreaker, SourceQueue } from "../core/browser.js";
import { gotoGuarded, withSourceSession } from "../core/browser.js";
import type {
  CandidateRef,
  Location,
  SourceAdapter,
  SourceRecord,
  WebsiteVerdictResult,
} from "../core/SourceAdapter.js";

export const SOURCE = "wolt";

export interface WoltVenuePayload {
  venue?: {
    name?: string;
    location?: { coordinates?: [number, number] };
    address?: string;
  };
}

export interface WoltVenueFields {
  name: string | null;
  lat: number | null;
  lng: number | null;
  address: string | null;
}

/** Map the documented `consumer-api.wolt.com` venue-page payload shape
 * into flat fields — pure, so it's testable against a JSON fixture with
 * no browser or network at all. GeoJSON-style `[lng, lat]` order per
 * Wolt's own convention (confirmed by their public API docs, not by a
 * live capture this session — see this file's docblock). */
export function parseWoltVenuePayload(payload: WoltVenuePayload): WoltVenueFields {
  const [lng, lat] = payload.venue?.location?.coordinates ?? [null, null];
  return {
    name: payload.venue?.name ?? null,
    lat: lat ?? null,
    lng: lng ?? null,
    address: payload.venue?.address ?? null,
  };
}

export interface CreateWoltAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createWoltAdapter(options: CreateWoltAdapterOptions): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    /** Wolt is a "rich data" source, not a discovery one (plan 02 §3's
     * table) — same reasoning as `efood.ts`. Not implemented: this
     * session could not confirm a working area-listing endpoint/page
     * live (see docblock), so guessing one here would be worse than
     * refusing — the real workflow always starts from a known business
     * name/area (plan 02 §5), never an open crawl of all of Wolt. */
    async discover(): Promise<CandidateRef[]> {
      throw new Error(
        "wolt.ts.discover() is not implemented — Wolt is a rich-data source, not a " +
          "discovery source (plan 02 §3); build a CandidateRef from google.ts's/efood.ts's " +
          "result plus a resolved Wolt venue slug instead.",
      );
    },

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          const response = await gotoGuarded(page, ref.profileUrl, session);
          const payload = (await response?.json().catch(() => null)) as WoltVenuePayload | null;
          const info = parseWoltVenuePayload(payload ?? {});
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { payload },
            fields: {
              name: info.name ?? ref.name,
              coords:
                info.lat !== null && info.lng !== null
                  ? { value: { lat: info.lat, lng: info.lng }, provenance: { source: SOURCE, scrapedAt } }
                  : null,
              address: info.address
                ? { value: info.address, provenance: { source: SOURCE, scrapedAt } }
                : null,
              presence: { wolt: ref.profileUrl },
            },
          };
        } finally {
          await page.close();
        }
      });
    },

    /** Same reasoning as `efood.ts` — a Wolt listing says nothing about
     * an owned website. */
    async detectWebsite(): Promise<WebsiteVerdictResult> {
      return {
        verdict: "MAYBE",
        websiteUrl: null,
        reason: "Wolt listings carry no signal about an owned website — see google.ts",
      };
    },
  };
}
