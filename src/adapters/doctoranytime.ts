/**
 * doctoranytime.gr adapter (plan 02 §3): the doctor vertical's primary
 * rich-data source (specialty/services/hours/reviews) + the
 * `doctoranytime` presence link.
 *
 * Re-verify findings (plan 02 §9), captured live this session
 * (2026-09-07):
 * - URL shape: search results at `/s/<SpecialtySlug>/<AREA>` (e.g.
 *   `/s/Ofthalmiatros/ATHINA`), profile pages at
 *   `/d/<SpecialtySlug>/<doctor-slug>?area=<AREA>`. No consent wall, no
 *   login required for either.
 * - Profile pages carry a real `schema.org/Physician` JSON-LD block:
 *   `name`, `medicalSpecialty`, `image`, `description`, `telephone`,
 *   `location.geo.{latitude,longitude}`, `aggregateRating.{ratingValue,
 *   reviewCount}`. This is the primary extraction target — far more
 *   stable than the page's own (React, likely-obfuscated-class) DOM.
 * - Services/credentials/insurance/languages are NOT in the JSON-LD; they
 *   render as plain page text under "Υπηρεσίες"/"Βιογραφικό και
 *   καριέρα" tabs, license number as "Αριθμός αδείας: <n>" in the profile
 *   text. This adapter does not attempt to parse those free-text sections
 *   — the `raw.html`/text capture is kept for a human (or a later,
 *   more targeted pass) rather than a brittle regex over prose.
 * - Anti-bot posture: none observed (no CAPTCHA/consent) for a single,
 *   human-paced page view — still route every real run through
 *   `core/browser.ts`'s pacing/circuit-breaker, never bypass it because a
 *   one-off check looked clean.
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
import { readJsonLd } from "./_shared.js";

export const SOURCE = "doctoranytime";

export interface DoctoranytimePhysicianFields {
  name: string | null;
  specialty: string | null;
  phone: string | null;
  lat: number | null;
  lng: number | null;
  ratingValue: number | null;
  reviewCount: number | null;
}

interface JsonLdPhysician {
  "@type": "Physician" | string;
  name?: string;
  medicalSpecialty?: string;
  telephone?: string;
  location?: { geo?: { latitude?: string | number; longitude?: string | number } };
  aggregateRating?: { ratingValue?: string | number; reviewCount?: number };
}

/** Pull the `schema.org/Physician` block out of a profile page's JSON-LD
 * — pure, testable against a plain JSON fixture with no browser at all. */
export function parseDoctoranytimeJsonLd(blocks: unknown[]): DoctoranytimePhysicianFields {
  const physician = blocks.find(
    (b): b is JsonLdPhysician =>
      typeof b === "object" && b !== null && (b as { "@type"?: unknown })["@type"] === "Physician",
  );
  const lat = physician?.location?.geo?.latitude;
  const lng = physician?.location?.geo?.longitude;
  const rating = physician?.aggregateRating?.ratingValue;
  return {
    name: physician?.name ?? null,
    specialty: physician?.medicalSpecialty ?? null,
    phone: physician?.telephone ?? null,
    lat: lat !== undefined ? Number.parseFloat(String(lat)) : null,
    lng: lng !== undefined ? Number.parseFloat(String(lng)) : null,
    ratingValue: rating !== undefined ? Number.parseFloat(String(rating)) : null,
    reviewCount: physician?.aggregateRating?.reviewCount ?? null,
  };
}

export interface CreateDoctoranytimeAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createDoctoranytimeAdapter(
  options: CreateDoctoranytimeAdapterOptions,
): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    async discover(location: Location): Promise<CandidateRef[]> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          const area = location.area.toUpperCase().replace(/\s+/g, "-");
          // A specialty must still be chosen by the caller in practice
          // (plan 02 §5 — this tool is always given a specific business,
          // never "browse every doctor"); this defaults to a general
          // listing slug as a placeholder for that caller-supplied value.
          await gotoGuarded(page, `https://www.doctoranytime.gr/s/Iatros/${area}`, session);
          const links = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/d/"]')].map((a) => ({
              href: a.href,
              label: a.textContent ?? "",
            })),
          );
          return links
            .filter((link) => link.label.trim())
            .map((link) => ({
              source: SOURCE,
              vertical: "doctor" as const,
              externalId: link.href,
              name: link.label.trim(),
              area: location.area,
              profileUrl: link.href,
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
          const blocks = await readJsonLd(page);
          const info = parseDoctoranytimeJsonLd(blocks);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { jsonLd: blocks },
            fields: {
              name: info.name ?? ref.name,
              coords:
                info.lat !== null && info.lng !== null
                  ? { value: { lat: info.lat, lng: info.lng }, provenance: { source: SOURCE, scrapedAt } }
                  : null,
              phone: info.phone
                ? { value: info.phone, provenance: { source: SOURCE, scrapedAt } }
                : null,
              presence: { doctoranytime: ref.profileUrl },
            },
          };
        } finally {
          await page.close();
        }
      });
    },

    /** doctoranytime is the doctor vertical's primary *data* source, not
     * a website-verdict one — same reasoning as `efood.ts`/`wolt.ts` for
     * restaurants. */
    async detectWebsite(): Promise<WebsiteVerdictResult> {
      return {
        verdict: "MAYBE",
        websiteUrl: null,
        reason: "doctoranytime listings carry no signal about an owned website — see google.ts",
      };
    },
  };
}
