/**
 * Instagram adapter (plan 02 §3): follower-count capture for the verdict
 * heuristic + `presence`, from a **public profile page's `og:description`
 * meta tag** — no login needed. Verified live this session (2026-09-07)
 * against `instagram.com/efoodgr`: the tag reads exactly "122K Followers,
 * 8 Following, 3,799 Posts - ...", which `extractFollowerCount` (in
 * `_shared.ts`) parses directly.
 *
 * This adapter deliberately does NOT try to extract the profile's
 * link-in-bio URL: that link is not present in the logged-out page's
 * meta tags, and this session did not verify a reliable way to read it
 * without authenticating (out of scope — never scrape a personal logged-in
 * account, plan 02 §2). `detectWebsite` always returns `MAYBE` as a
 * result — Instagram contributes a follower-count signal, not a website
 * verdict.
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
import { extractFollowerCount, readOgDescription } from "./_shared.js";

export const SOURCE = "instagram";

export async function extractInstagramFollowerCount(page: {
  evaluate: <T>(fn: () => T) => Promise<T>;
}): Promise<number | null> {
  const description = await readOgDescription(page);
  return description ? extractFollowerCount(description, "Followers") : null;
}

export interface CreateInstagramAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createInstagramAdapter(options: CreateInstagramAdapterOptions): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    /** Enrichment-only (plan 02 §3's table: link-in-bio capture, not a
     * discovery source) — a handle has to come from somewhere else
     * (Google's knowledge panel, e-food's/the operator's own notes)
     * before this adapter has anything to scrape. */
    async discover(_location: Location): Promise<CandidateRef[]> {
      throw new Error(
        "instagram.ts.discover() is not implemented — Instagram is enrichment-only " +
          "(plan 02 §3); build a CandidateRef from a handle found elsewhere.",
      );
    },

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const followers = await extractInstagramFollowerCount(page);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { followers },
            fields: {
              presence: { instagram: ref.profileUrl },
            },
          };
        } finally {
          await page.close();
        }
      });
    },

    async detectWebsite(): Promise<WebsiteVerdictResult> {
      return {
        verdict: "MAYBE",
        websiteUrl: null,
        reason: "Instagram's link-in-bio isn't read without authenticating — see docblock",
      };
    },
  };
}
