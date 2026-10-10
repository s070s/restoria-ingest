/**
 * vrisko.gr adapter (plan 02 §3): discovery + verdict-heuristic input for
 * the doctor vertical + the `vrisko` presence link.
 *
 * Re-verify findings (plan 02 §9), captured live this session
 * (2026-09-07) — **weaker confidence than `xrysos-odigos.ts`**: this
 * session confirmed the category-listing URL shape
 * (`/dir/<category-slug>/`, e.g. `/dir/ofthalmiatroi/`) and its card
 * layout (name, rating, review count, address, description, specialty
 * tags — no login, no consent wall) and one profile-link href shape
 * (`/advdetails/<opaque-hash>`), but did **not** reach an actual profile
 * page this session, so the phone/website extraction below is modeled
 * on xo.gr's own pattern (a directory site of the same general kind) as
 * a starting point, not a confirmed vrisko.gr capture. Re-verify against
 * a real vrisko.gr profile page before relying on `scrape()`/
 * `detectWebsite()` beyond fixture tests.
 */

import type { Page } from "playwright";
import type { CircuitBreaker, SourceQueue } from "../core/browser.js";
import { gotoGuarded, withSourceSession } from "../core/browser.js";
import type {
  CandidateRef,
  Location,
  SourceAdapter,
  SourceRecord,
  WebsiteVerdictResult,
} from "../core/SourceAdapter.js";
import { classifyWebsiteCandidate } from "./_shared.js";

export const SOURCE = "vrisko";

/** Find an `<a>` whose visible text is exactly "Website" and return its
 * href, or `null` — same unverified-selector caveat as `xo.gr`'s adapter
 * (see this file's docblock): matched on rendered text, not a CSS class. */
export async function extractVriskoWebsiteHref(page: Pick<Page, "evaluate">): Promise<string | null> {
  return page.evaluate(() => {
    const link = [...document.querySelectorAll("a")].find(
      (a) => a.textContent?.trim().toLowerCase() === "website",
    );
    return link?.href ?? null;
  });
}

/** A Greek landline/mobile number embedded in page text, e.g.
 * "2421000000" or "6912345678" — 10 digits, same shape as `xo.gr`'s
 * `<title>`-embedded phone. */
export function parseVriskoPhone(text: string): string | null {
  const match = text.match(/\b(\d{10})\b/);
  return match ? match[1] : null;
}

export interface CreateVriskoAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createVriskoAdapter(options: CreateVriskoAdapterOptions): SourceAdapter {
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
          // A category slug must still be chosen by the caller in
          // practice (same reasoning as `xrysos-odigos.ts`).
          await gotoGuarded(page, "https://www.vrisko.gr/dir/ofthalmiatroi/", session);
          const links = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/advdetails/"]')].map(
              (a) => ({ href: a.href, label: a.textContent ?? "" }),
            ),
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

    // raw keeps only what was parsed — never the page text (a natural person's profile).
    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const bodyText = await page.evaluate(() => document.body.innerText);
          const phone = parseVriskoPhone(bodyText);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { phone },
            fields: {
              phone: phone ? { value: phone, provenance: { source: SOURCE, scrapedAt } } : null,
              presence: { vrisko: ref.profileUrl },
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
          const websiteHref = await extractVriskoWebsiteHref(page);
          const { verdict, reason } = classifyWebsiteCandidate(websiteHref);
          return { verdict, websiteUrl: websiteHref, reason };
        } finally {
          await page.close();
        }
      });
    },
  };
}
