/**
 * e-food adapter (plan 02 §3): restaurant menu/photos/hours + the `efood`
 * presence link.
 *
 * Verified live this session (2026-09-07) against
 * `https://www.e-food.gr/delivery/ilioupoli/psitopoleio-o-ymittos-8568900`
 * (Ymittos's real listing): a `schema.org/Restaurant` JSON-LD block
 * (name/address/geo/servesCuisine/image) is present and public, no login
 * needed. The menu itself — categories, item names/descriptions, and a
 * "Από X€" starting price for items with size/topping variations — renders
 * directly into the page too, also without login. Plan 02 §9 flags
 * e-food's catalog as "session-gated"; this session did not hit that gate
 * on a public listing page, so it likely applies to a *further* step (an
 * exact per-variation price, or checkout) rather than the base catalog —
 * re-verify this distinction before relying on it, and keep the
 * manual-capture (DevTools-JSON export) fallback as a first-class path
 * regardless, per the todo.
 */

import type { Page } from "playwright";
import type { CircuitBreaker, SourceQueue } from "../core/browser.js";
import { gotoGuarded, withSourceSession } from "../core/browser.js";
import type { RestaurantCatalogItem } from "../core/canonical.js";
import type {
  CandidateRef,
  Location,
  SourceAdapter,
  SourceRecord,
  WebsiteVerdictResult,
} from "../core/SourceAdapter.js";

export const SOURCE = "efood";

export interface EfoodRestaurantFields {
  name: string | null;
  street: string | null;
  area: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  cuisines: string[];
}

interface EfoodJsonLdRestaurant {
  "@type": "Restaurant" | string;
  name?: string;
  address?: { streetAddress?: string; addressLocality?: string; addressRegion?: string };
  geo?: { latitude?: number; longitude?: number };
  servesCuisine?: string[];
}

/** Pull the `schema.org/Restaurant` block out of a page's JSON-LD scripts
 * — pure, no DOM access, so it's testable against a plain JSON fixture
 * with no browser at all. */
export function parseEfoodJsonLd(blocks: unknown[]): EfoodRestaurantFields {
  const restaurant = blocks.find(
    (b): b is EfoodJsonLdRestaurant =>
      typeof b === "object" && b !== null && (b as { "@type"?: unknown })["@type"] === "Restaurant",
  );
  return {
    name: restaurant?.name ?? null,
    street: restaurant?.address?.streetAddress ?? null,
    area: restaurant?.address?.addressLocality ?? null,
    city: restaurant?.address?.addressRegion ?? null,
    lat: restaurant?.geo?.latitude ?? null,
    lng: restaurant?.geo?.longitude ?? null,
    cuisines: restaurant?.servesCuisine ?? [],
  };
}

export interface EfoodMenuCategoryFixture {
  name: string;
  items: Array<{ name: string; description: string; priceText: string }>;
}

/**
 * Map e-food's rendered price text ("4,10€" or "Από 4,10€") into
 * `RestaurantCatalogItem`'s `price`/`priceLabel` — `priceLabel`, per the
 * site repo's own convention (`src/lib/schema.ts`'s comment on
 * `priceLabel`), must be the *cheapest* variation, which "Από X€" already
 * is; a flat "X€" has no variations, so it becomes `price` alone.
 */
export function parseEfoodPrice(priceText: string): { price: number; priceLabel: string | null } {
  const hasVariations = /^από\s/i.test(priceText.trim());
  const numeric = priceText.replace(/[^\d,]/g, "").replace(",", ".");
  const price = Number.parseFloat(numeric) || 0;
  return { price, priceLabel: hasVariations ? priceText.trim() : null };
}

/** Map one scraped category's items into `RestaurantCatalogItem`s (missing
 * `slug`/`categorySlug` are filled in by the caller, which knows the
 * business's existing catalog and must keep slugs stable across scrapes). */
export function mapEfoodCategory(
  category: EfoodMenuCategoryFixture,
  categorySlug: string,
  slugify: (name: string) => string,
  scrapedAt: string,
): RestaurantCatalogItem[] {
  return category.items.map((item) => {
    const { price, priceLabel } = parseEfoodPrice(item.priceText);
    return {
      slug: slugify(item.name),
      categorySlug,
      name: { el: item.name, en: "" },
      description: { el: item.description, en: "" },
      price,
      priceLabel,
      photo: null,
      popular: false,
      source: SOURCE,
      scrapedAt,
    };
  });
}

export interface CreateEfoodAdapterOptions {
  queue: SourceQueue;
  profileDir: string;
  circuitBreaker?: CircuitBreaker;
}

async function readJsonLdBlocks(page: Pick<Page, "evaluate">): Promise<unknown[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('script[type="application/ld+json"]')].map((node) => {
      try {
        return JSON.parse(node.textContent ?? "null");
      } catch {
        return null;
      }
    }),
  );
}

export function createEfoodAdapter(options: CreateEfoodAdapterOptions): SourceAdapter {
  const session = {
    source: SOURCE,
    profileDir: options.profileDir,
    circuitBreaker: options.circuitBreaker,
  };

  return {
    source: SOURCE,

    /**
     * e-food is a "rich data" source, not a discovery one (plan 02 §3's
     * table) — its area-listing page (`/delivery/<area-slug>`) is where a
     * candidate list *could* come from, but this tool's real workflow
     * (plan 02 §5) is always "given a specific business," so this only
     * enumerates that one area page rather than crawling all of e-food.
     */
    async discover(location: Location): Promise<CandidateRef[]> {
      return withSourceSession(options.queue, session, async (context) => {
        const page = await context.newPage();
        try {
          const areaSlug = location.area.toLowerCase().replace(/\s+/g, "-");
          await gotoGuarded(page, `https://www.e-food.gr/delivery/${areaSlug}`, session);
          const links = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/delivery/"]')].map((a) => ({
              href: a.href,
              label: a.textContent ?? "",
            })),
          );
          return links
            .filter((link) => /\/delivery\/[^/]+\/[^/]+-\d+/.test(link.href) && link.label.trim())
            .map((link) => ({
              source: SOURCE,
              vertical: "restaurant" as const,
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
          const blocks = await readJsonLdBlocks(page);
          const info = parseEfoodJsonLd(blocks);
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
              address: info.street
                ? { value: info.street, provenance: { source: SOURCE, scrapedAt } }
                : null,
              presence: { efood: ref.profileUrl },
            },
          };
        } finally {
          await page.close();
        }
      });
    },

    /** e-food is never itself the "website" signal — a business's e-food
     * listing existing says nothing about whether it also has its own
     * site, so this always reports `MAYBE`; the real verdict comes from
     * `google.ts`. */
    async detectWebsite(): Promise<WebsiteVerdictResult> {
      return {
        verdict: "MAYBE",
        websiteUrl: null,
        reason: "e-food listings carry no signal about an owned website — see google.ts",
      };
    },
  };
}
