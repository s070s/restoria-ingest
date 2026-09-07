/**
 * `CanonicalBusiness` — the merged, vertical-tagged record every adapter's
 * scrape output folds into (plan 02 §4). Maps to the site repo's
 * `content.json` schema (`src/lib/schema.ts` in `Restoria`) so a scrape can
 * pour straight into a template preset or a new site's `content.json` —
 * the shapes below mirror that schema's `RestaurantCatalog`/`DoctorPractice`
 * branches field-for-field, so the future `CanonicalBusiness -> content.json`
 * mapper (plan 26/27) is a reshape, not a redesign.
 */

export type Vertical = "restaurant" | "doctor";

/** Bilingual text, matching the site repo's `Localized` shape. */
export interface Localized {
  el: string;
  en: string;
}

export type WebsiteVerdict = "NONE" | "MAYBE" | "HAS";

/**
 * Which source produced a value, and when. Carried per-field (not just
 * per-record) so a merge across sources (plan 02 §5) can apply the
 * source-priority list field by field — e.g. Google wins for `phone`, but
 * e-food wins for `hours` — and so no field silently claims a provenance it
 * doesn't have.
 */
export interface Provenance {
  source: string;
  scrapedAt: string; // ISO 8601
}

export interface Sourced<T> {
  value: T;
  provenance: Provenance;
}

export interface Coords {
  lat: number;
  lng: number;
}

// --- restaurant catalog (mirrors `RestaurantCatalog` in the site's schema.ts) ---

export interface RestaurantCatalogCategory {
  slug: string;
  name: Localized;
  order: number;
}

export interface RestaurantCatalogItem {
  slug: string;
  categorySlug: string;
  name: Localized;
  description: Localized;
  price: number;
  priceLabel: string | null;
  /** Local file path once `images.ts` (p02-04) has downloaded + normalized it. */
  photo: string | null;
  popular: boolean;
  source: string;
  scrapedAt: string;
}

export interface RestaurantCatalog {
  categories: RestaurantCatalogCategory[];
  items: RestaurantCatalogItem[];
}

// --- doctor practice (mirrors `DoctorPractice` in the site's schema.ts) ---

export interface DoctorCredential {
  title: Localized;
  year: number | null;
  institution: string;
}

export interface DoctorService {
  slug: string;
  name: Localized;
  description: Localized;
  duration: number | null;
  icon: string | null;
  source: string;
  scrapedAt: string;
}

export interface DoctorPracticeCatalog {
  doctorName: Localized;
  specialty: Localized;
  credentials: DoctorCredential[];
  services: DoctorService[];
  insurance: string[];
  languages: string[];
}

/**
 * The vertical-tagged catalog half of a `CanonicalBusiness` — a
 * discriminated union so a restaurant record can never be read as if it had
 * `practice`-shaped data, and vice versa (the same discipline as the site
 * repo's own `ContentSchema` union).
 */
export type CanonicalCatalog =
  | { vertical: "restaurant"; catalog: RestaurantCatalog }
  | { vertical: "doctor"; catalog: DoctorPracticeCatalog };

/**
 * A platform profile URL captured alongside info/images (plan 02 §3) —
 * lands in `business_sources.url` and, downstream, in the site's `presence`
 * block (plan 14).
 */
export type PresenceKey =
  | "efood"
  | "wolt"
  | "google"
  | "googleMaps"
  | "doctoranytime"
  | "xrysosOdigos"
  | "vrisko"
  | "instagram"
  | "facebook"
  | "tiktok";

/**
 * The merged record for one business, folded from every source that scraped
 * it (plan 02 §4/§5). `vertical`/`catalog` come from `CanonicalCatalog`;
 * everything else is shared across verticals.
 */
export type CanonicalBusiness = {
  placeId: string | null;
  name: string;
  nameNorm: string;
  area: string;
  city: string;
  coords: Sourced<Coords> | null;
  phone: Sourced<string> | null;
  email: Sourced<string> | null;
  address: Sourced<string> | null;
  websiteVerdict: WebsiteVerdict | null;
  websiteUrl: string | null;
  qualityScore: number;
  presence: Partial<Record<PresenceKey, string>>;
  firstSeenAt: string;
  lastSeenAt: string;
} & CanonicalCatalog;
