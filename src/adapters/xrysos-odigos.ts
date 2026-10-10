/**
 * xo.gr (Χρυσός Οδηγός) adapter (plan 02 §3): discovery + verdict-heuristic
 * input for the doctor vertical + the `xrysosOdigos` presence link.
 *
 * Re-verify findings (plan 02 §9), captured live this session
 * (2026-09-07):
 * - URL shape: category listing at `/dir-az/<Letter>/<CategorySlug>/`
 *   (e.g. `/dir-az/O/Ofthalmiatroi/`), profile pages at
 *   `/profile/profile-<numericId>/el/`. No consent wall, no login.
 * - **No `schema.org` JSON-LD** on either page type (checked via
 *   `document.querySelectorAll('script[type="application/ld+json"]')` on
 *   a live profile page — empty). This is DOM/text extraction, unlike
 *   `doctoranytime.ts`.
 * - The profile page's own `<title>` embeds the phone number verbatim
 *   (e.g. "ΠΑΡΑΔΕΙΓΜΑΤΟΣ ΕΛΕΝΗ Οφθαλμίατρος | Βόλος (Κέντρο) | 2421000000 |
 *   xo.gr") — the single most reliable field to extract, since it
 *   doesn't depend on any CSS class surviving a redesign.
 * - The category **listing** page's business cards show a "Website"
 *   action link only when xo.gr has one on file for that business — this
 *   is the verdict-heuristic input this adapter contributes (plan 02
 *   §6). Extracted by visible link text ("Website"), not a CSS class,
 *   since no stable selector was confirmed for it this session.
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

export const SOURCE = "xrysosOdigos";

/** xo.gr's profile `<title>` embeds the phone verbatim, e.g. "NAME
 * Specialty | Area | 2421000000 | xo.gr" — pull the 10-digit run out. */
export function parseXoTitlePhone(title: string): string | null {
  const match = title.match(/\b(\d{10})\b/);
  return match ? match[1] : null;
}

/** Find an `<a>` whose visible text is exactly "Website" and return its
 * href, or `null` — no CSS class was confirmed live for this button (see
 * this file's docblock), so this matches on rendered text instead. */
export async function extractXoWebsiteHref(page: Pick<Page, "evaluate">): Promise<string | null> {
  return page.evaluate(() => {
    const link = [...document.querySelectorAll("a")].find(
      (a) => a.textContent?.trim().toLowerCase() === "website",
    );
    return link?.href ?? null;
  });
}

export interface CreateXrysosOdigosAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createXrysosOdigosAdapter(
  options: CreateXrysosOdigosAdapterOptions,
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
          // A category slug must still be chosen by the caller in
          // practice (plan 02 §5 — always a specific business, never
          // "browse every category"); this is a placeholder listing.
          await gotoGuarded(page, "https://www.xo.gr/dir-az/O/Ofthalmiatroi/", session);
          const links = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/profile/profile-"]')].map(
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

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const raw = await page.evaluate(() => ({ title: document.title }));
          const phone = parseXoTitlePhone(raw.title);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { ...raw },
            fields: {
              phone: phone ? { value: phone, provenance: { source: SOURCE, scrapedAt } } : null,
              presence: { xrysosOdigos: ref.profileUrl },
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
          const websiteHref = await extractXoWebsiteHref(page);
          const { verdict, reason } = classifyWebsiteCandidate(websiteHref);
          return { verdict, websiteUrl: websiteHref, reason };
        } finally {
          await page.close();
        }
      });
    },
  };
}
