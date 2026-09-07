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

// --- mapping to content.json shapes (plan 02 §4/§7, p02-08) ---

/**
 * The `identity`/`contact`/`presence` shape every `content.json` shares,
 * regardless of vertical — what `toRestaurantContent`/`toDoctorContent`
 * both produce before adding their own vertical-tagged block. Field
 * names/shapes mirror the site repo's `src/lib/schema.ts` (`Identity`,
 * `Contact`, `Presence`) as checked 2026-09-07 — re-check that file if
 * this drifts.
 */
export interface MappedContentCore {
  identity: { name: Localized; domain: string | null };
  contact: {
    phone: string;
    email: string | null;
    address: { street: string; zip: string; area: string; city: string; full: string };
    coords: Coords | null;
  };
  presence: Partial<Record<PresenceKey, string>>;
}

function mapCore(business: CanonicalBusiness): MappedContentCore {
  return {
    identity: {
      name: { el: business.name, en: "" },
      // Only claim the site's own canonical domain once the verdict is
      // confirmed HAS — a MAYBE/NONE business has no owned domain to set.
      domain: business.websiteVerdict === "HAS" ? business.websiteUrl : null,
    },
    contact: {
      // content.json's `Contact.phone` is required/non-nullable; an
      // un-scraped phone becomes "" for the operator to fill in by hand
      // rather than blocking the whole mapping on one missing field.
      phone: business.phone?.value ?? "",
      email: business.email?.value ?? null,
      address: {
        // No adapter parses street/zip separately out of a scraped
        // address string yet — `full` carries whatever was scraped;
        // `street`/`zip` are left blank for the operator to split by hand.
        street: "",
        zip: "",
        area: business.area,
        city: business.city,
        full: business.address?.value ?? "",
      },
      coords: business.coords?.value ?? null,
    },
    presence: business.presence,
  };
}

export interface RestaurantContentMapping extends MappedContentCore {
  catalog: {
    categories: RestaurantCatalogCategory[];
    items: Array<{
      slug: string;
      categorySlug: string;
      name: Localized;
      description: Localized;
      price: number;
      priceLabel: string | null;
      photo: string | null;
      popular: boolean;
      active: boolean;
      efoodId: string | number | null;
      needsTranslation: boolean;
    }>;
  };
}

/**
 * Map a restaurant `CanonicalBusiness` into the `identity`/`contact`/
 * `presence`/`catalog` blocks of a `content.json` (plan 14, the site
 * repo's `RestaurantCatalog`) — throws if `business.vertical` isn't
 * `"restaurant"`, mirroring the site repo's own `narrowToRestaurant`
 * discipline (`src/lib/schema.ts`).
 */
export function toRestaurantContent(business: CanonicalBusiness): RestaurantContentMapping {
  if (business.vertical !== "restaurant") {
    throw new Error(`toRestaurantContent called on a "${business.vertical}" business`);
  }
  return {
    ...mapCore(business),
    catalog: {
      categories: business.catalog.categories,
      items: business.catalog.items.map((item) => ({
        slug: item.slug,
        categorySlug: item.categorySlug,
        name: item.name,
        description: item.description,
        price: item.price,
        priceLabel: item.priceLabel,
        photo: item.photo,
        popular: item.popular,
        active: true,
        efoodId: null,
        needsTranslation: item.name.en === "",
      })),
    },
  };
}

export interface DoctorContentMapping extends MappedContentCore {
  practice: {
    doctorName: Localized;
    specialty: Localized;
    credentials: DoctorCredential[];
    services: DoctorService[];
    insurance: string[];
    languages: string[];
    registrationNo: string | null;
    expertise: Localized[];
  };
}

/**
 * Map a doctor `CanonicalBusiness` into the `identity`/`contact`/
 * `presence`/`practice` blocks of a `content.json` (plan 17, the site
 * repo's `DoctorPractice`) — throws if `business.vertical` isn't
 * `"doctor"`.
 */
export function toDoctorContent(business: CanonicalBusiness): DoctorContentMapping {
  if (business.vertical !== "doctor") {
    throw new Error(`toDoctorContent called on a "${business.vertical}" business`);
  }
  return {
    ...mapCore(business),
    practice: {
      doctorName: business.catalog.doctorName,
      specialty: business.catalog.specialty,
      credentials: business.catalog.credentials,
      services: business.catalog.services,
      insurance: business.catalog.insurance,
      languages: business.catalog.languages,
      // Not captured by any doctor-vertical adapter yet (plan 02 §3's
      // source table has no source for these) — left for the operator or
      // a later adapter; the site schema itself defaults both the same way.
      registrationNo: null,
      expertise: [],
    },
  };
}
