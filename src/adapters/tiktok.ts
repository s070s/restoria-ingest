/**
 * TikTok adapter (plan 02 §3): follower-count capture for the verdict
 * heuristic + `presence`.
 *
 * **Not independently verified live this session** (plan 02 §9 — do this
 * before relying on it beyond fixture tests) — TikTok's public profile
 * `og:description` is widely documented as following the same "X
 * Followers, Y Likes" shape Instagram/Facebook use, which is why this
 * reuses `extractFollowerCount` unchanged, but that shape was not
 * re-confirmed against a live TikTok page here. Same posture as
 * `instagram.ts`/`facebook.ts` on the website signal otherwise.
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

export const SOURCE = "tiktok";

export async function extractTiktokFollowerCount(page: {
  evaluate: <T>(fn: () => T) => Promise<T>;
}): Promise<number | null> {
  const description = await readOgDescription(page);
  return description ? extractFollowerCount(description, "Followers") : null;
}

export interface CreateTiktokAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

export function createTiktokAdapter(options: CreateTiktokAdapterOptions): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    async discover(_location: Location): Promise<CandidateRef[]> {
      throw new Error(
        "tiktok.ts.discover() is not implemented — TikTok is enrichment-only " +
          "(plan 02 §3); build a CandidateRef from a handle found elsewhere.",
      );
    },

    async scrape(ref: CandidateRef): Promise<SourceRecord> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          await gotoGuarded(page, ref.profileUrl, session);
          const followers = await extractTiktokFollowerCount(page);
          const scrapedAt = new Date().toISOString();
          return {
            ref,
            scrapedAt,
            raw: { followers },
            fields: {
              presence: { tiktok: ref.profileUrl },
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
        reason: "TikTok's link-in-bio isn't read without authenticating — see docblock",
      };
    },
  };
}
