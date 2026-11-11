/**
 * `CanonicalBusiness` — the merged, vertical-tagged record every adapter's
 * scrape output folds into (plan 02 §4). Maps to the site repo's
 * `content.json` schema (`src/lib/schema.ts` in `Restoria`) so a scrape can
 * pour straight into a template preset or a new site's `content.json` —
 * the shapes below mirror that schema's `DoctorPractice` branch
 * field-for-field, so the future `CanonicalBusiness -> content.json` mapper
 * (plan 26/27) is a reshape, not a redesign.
 */

/** Supported verticals. A new one (clinic, pharmacy, ...) is one more entry here plus one more
 * branch in `CanonicalCatalog`. */
export const VERTICALS = ["doctor"] as const;

export type Vertical = (typeof VERTICALS)[number];

export const DEFAULT_VERTICAL: Vertical = "doctor";

export function isVertical(value: string): value is Vertical {
  return (VERTICALS as readonly string[]).includes(value);
}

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
 * another source wins for `hours` — and so no field silently claims a provenance it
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
 * discriminated union (one branch today) so a record can never be read as if it had
 * another vertical's data once more verticals are added (the same discipline as the
 * site repo's own `ContentSchema` union).
 */
export type CanonicalCatalog =
  | { vertical: "doctor"; catalog: DoctorPracticeCatalog };

/**
 * A platform profile URL captured alongside info/images (plan 02 §3) —
 * lands in `business_sources.url` and, downstream, in the site's `presence`
 * block (plan 14).
 */
export type PresenceKey =
  | "google"
  | "googleMaps"
  | "doctoranytime"
  | "xrysosOdigos"
  | "vrisko"
  | "instagram"
  | "facebook"
  | "tiktok"
  | "linkedin";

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
 * regardless of vertical — what `toDoctorContent`
 * produces before adding its vertical-tagged block. Field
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

/** The fields `mapCore` reads — lets the offline `intake` command map a stored row without a full catalog. */
export type CoreMappingInput = Pick<
  CanonicalBusiness,
  "name" | "area" | "city" | "phone" | "email" | "address" | "coords" | "websiteVerdict" | "websiteUrl" | "presence"
>;

export function mapCore(business: CoreMappingInput): MappedContentCore {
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

/**
 * One scraped review plus the aggregate it came from — the `RatingScrape` the site repo's
 * `src/lib/rating-sync.ts` consumes (field for field, `source` is its `FeaturedReview.source`).
 */
export interface RatingScrape {
  average: number;
  count: number;
  reviews: {
    author: string;
    stars: number;
    text: string;
    originalDate: string;
    sourceUrl: string;
    /** The platform label a review card prints beside the date ("Google", "DoctorAnytime"). */
    source: string | null;
  }[];
}

/** The doctor mapping's `contact`: the core one plus the social links the site's `Contact.socials` stores. */
export type DoctorContactMapping = MappedContentCore["contact"] & {
  socials: Record<"instagram" | "facebook" | "tiktok" | "linkedin", string | null>;
};

/** `YYYY-MM-DD`, the date part of an ISO 8601 timestamp. */
const ISO_DATE_LENGTH = 10;

/** The links the site's `Presence` stores; the social ones go to `contact.socials` instead. */
const PRESENCE_KEYS: readonly PresenceKey[] = ["google", "googleMaps", "doctoranytime", "xrysosOdigos", "vrisko"];

export interface DoctorContentMapping extends Omit<MappedContentCore, "contact"> {
  contact: DoctorContactMapping;
  /**
   * The `rating` block of a content.json: only present when a reviews scrape was given. `asOf` is the capture
   * date; `featuredReviews` stays empty (the owner picks them) and the scraped reviews go to `candidates`,
   * as the engine's schema says.
   */
  rating: {
    average: number;
    count: number;
    asOf: string;
    featuredReviews: RatingScrape["reviews"];
    candidates: RatingScrape["reviews"];
  } | null;
  /** The props the `about-doctor` section can take from a scrape; `body` stays null (no source scrapes a biography). */
  aboutDoctor: { title: Localized; body: Localized | null };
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
 * repo's `DoctorPractice`), plus `contact.socials`, the about-doctor title
 * and — when a Google reviews scrape is given — the `rating` block. `capturedAt` (ISO 8601) is when that scrape
 * was made: its date part becomes the rating's `asOf`, which no writer may invent, so a scrape without it throws.
 */
export function toDoctorContent(
  business: CanonicalBusiness,
  ratingScrape: RatingScrape | null = null,
  capturedAt: string | null = null,
): DoctorContentMapping {
  if (ratingScrape && !capturedAt) {
    throw new Error("toDoctorContent needs the capture date of the reviews scrape (the rating's asOf)");
  }
  if (ratingScrape && capturedAt && Number.isNaN(Date.parse(capturedAt))) {
    throw new Error(`toDoctorContent got a capture date that is not a valid date: ${capturedAt}`);
  }
  // `doctor` is the only vertical today, so `business` is always a doctor. When a second vertical is
  // added, narrow here again (throw on a mismatch) before reading `business.catalog`.
  const core = mapCore(business);
  const presence: Partial<Record<PresenceKey, string>> = {};
  for (const key of PRESENCE_KEYS) {
    const url = business.presence[key];
    if (url) presence[key] = url;
  }
  return {
    ...core,
    presence,
    contact: {
      ...core.contact,
      socials: {
        instagram: business.presence.instagram ?? null,
        facebook: business.presence.facebook ?? null,
        tiktok: business.presence.tiktok ?? null,
        linkedin: business.presence.linkedin ?? null,
      },
    },
    rating:
      ratingScrape && capturedAt
        ? {
            average: ratingScrape.average,
            count: ratingScrape.count,
            asOf: capturedAt.slice(0, ISO_DATE_LENGTH),
            featuredReviews: [],
            // The scrape is Google's, so a review that names no platform is still a Google one.
            candidates: ratingScrape.reviews.map((review) => ({ ...review, source: review.source ?? "Google" })),
          }
        : null,
    aboutDoctor: { title: business.catalog.doctorName, body: null },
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
