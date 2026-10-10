/**
 * Facebook adapter (plan 02 §3): like-count capture for the verdict
 * heuristic + `presence`, from a **public page's `og:description`** — no
 * login needed. Verified live this session (2026-09-07) against
 * `facebook.com/efood.gr`: the tag reads exactly "efood, Iráklion. 242,790
 * likes · 2,306 talking about this · 877 were here. ...", which
 * `extractFollowerCount` (in `_shared.ts`) parses directly on the "likes"
 * keyword.
 *
 * Same posture as `instagram.ts` on the website signal: no link-in-bio
 * extraction without authenticating, so `detectWebsite` always returns
 * `MAYBE`.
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

export const SOURCE = "facebook";

export async function extractFacebookLikeCount(page: {
  evaluate: <T>(fn: () => T) => Promise<T>;
}): Promise<number | null> {
  const description = await readOgDescription(page);
  return description ? extractFollowerCount(description, "likes") : null;
}

export interface CreateFacebookAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createFacebookAdapter(options: CreateFacebookAdapterOptions): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    async discover(_location: Location): Promise<CandidateRef[]> {
      throw new Error(
        "facebook.ts.discover() is not implemented — Facebook is enrichment-only " +
          "(plan 02 §3); build a CandidateRef from a handle found elsewhere.",
      );
    },

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const likes = await extractFacebookLikeCount(page);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { likes },
            fields: {
              presence: { facebook: ref.profileUrl },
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
        reason: "Facebook's link-in-bio isn't read without authenticating — see docblock",
      };
    },
  };
}
