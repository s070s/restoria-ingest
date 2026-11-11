/**
 * Shared fixtures for the doctor-mapping tests: a scraped doctor record, a reviews scrape, and the
 * merge of a mapping over a copy of the engine's doctor example (plan 17 / RS-p17-10).
 *
 * Not itself a `*.test.ts` file, so `npm test`'s glob skips it.
 */

import { readFileSync } from "node:fs";
import type { CanonicalBusiness, DoctorContentMapping, RatingScrape } from "./canonical.js";

/** Same shape as `doctor.content.json`; read as plain JSON so this repo imports nothing from the engine. */
export type JsonObject = { [key: string]: unknown };

/** The doctor of the scraped record: deliberately not the engine example's doctor, so a leftover shows. */
export const FIXTURE_DOCTOR_NAME = "Δρ. Νικόλαος Ανδρέου";

export function doctorFixture(): CanonicalBusiness {
  return {
    vertical: "doctor",
    placeId: null,
    name: FIXTURE_DOCTOR_NAME,
    nameNorm: "dr nikolaos andreou",
    area: "Νέος Κόσμος",
    city: "Αθήνα",
    coords: null,
    phone: { value: "+302100000099", provenance: { source: "doctoranytime", scrapedAt: "2026-09-07T00:00:00Z" } },
    email: null,
    address: null,
    websiteVerdict: "MAYBE",
    websiteUrl: null,
    qualityScore: 0.5,
    presence: {
      doctoranytime: "https://www.doctoranytime.gr/d/Ourologos/andreou",
      google: "https://www.google.com/search?q=andreou+urologist",
      googleMaps: "https://www.google.com/maps/place/andreou/@37.99,23.73,17z",
      xrysosOdigos: "https://www.xo.gr/profile/profile-999/el/",
      vrisko: "https://www.vrisko.gr/advdetails/xyz",
      instagram: "https://www.instagram.com/andreou_urology",
      linkedin: "https://www.linkedin.com/in/andreou-urology",
    },
    firstSeenAt: "2026-08-01T00:00:00Z",
    lastSeenAt: "2026-09-07T00:00:00Z",
    catalog: {
      doctorName: { el: FIXTURE_DOCTOR_NAME, en: "" },
      specialty: { el: "Ουρολόγος", en: "" },
      credentials: [{ title: { el: "Διδάκτωρ", en: "" }, year: 2010, institution: "ΕΚΠΑ" }],
      services: [
        { slug: "consultation", name: { el: "Συμβουλή", en: "" }, description: { el: "", en: "" }, duration: 20, icon: null, source: "doctoranytime", scrapedAt: "2026-09-07T00:00:00Z" },
      ],
      insurance: ["ΕΟΠΥΥ"],
      languages: ["el", "en"],
    },
  };
}

export function ratingFixture(): RatingScrape {
  return {
    average: 4.7,
    count: 31,
    reviews: [
      {
        author: "Ελένη Μ.",
        stars: 5,
        text: "Εξαιρετικός γιατρός.",
        originalDate: "07/2026",
        sourceUrl: "https://www.google.com/maps/reviews/data=!4m8!14m7!1m6",
        source: "Google",
      },
    ],
  };
}

/** A copy of the engine's doctor example (`../Restoria/content/examples/doctor.content.json`). */
export function exampleContent(): JsonObject {
  return JSON.parse(readFileSync(new URL("./fixtures/doctor.content.json", import.meta.url), "utf8")) as JsonObject;
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The theme assets the site's owner sets by hand; a scrape never produces them, so the example's stay. */
export const OWNER_SET_PATHS: readonly string[] = ["identity.logo", "identity.icons", "identity.noindex"];

/** Paths whose empty form in the engine's schema is `null` (a nullable object, string or enum), not "" or {}. */
const NULL_EMPTY_PATHS: readonly string[] = ["identity.seoSiteName", "contact.mobile", "practice.medicalSpecialty"];

/** Prefixes whose children are nullable links in the engine's schema (`Url.nullable()`). */
const NULL_EMPTY_PREFIXES: readonly string[] = ["presence.", "contact.socials."];

/**
 * The empty form of an example value, in the shape the engine's schema accepts: null for a nullable field,
 * "" for text, [] for a list, the same keys emptied for an object (a `Localized` becomes `{ el: "", en: "" }`).
 * Booleans stay: they are switches with a default, not scraped data.
 */
function emptyLike(example: unknown, path: string): unknown {
  if (NULL_EMPTY_PATHS.includes(path) || NULL_EMPTY_PREFIXES.some((prefix) => path.startsWith(prefix))) return null;
  if (Array.isArray(example)) return [];
  if (typeof example === "string") return "";
  if (typeof example === "number") return null;
  if (!isPlainObject(example)) return example;
  return Object.fromEntries(Object.entries(example).map(([key, value]) => [key, emptyLike(value, `${path}.${key}`)]));
}

/**
 * Lays a mapped block over `base`, key by key. Whatever the mapping produced replaces the base value, a
 * null, an empty text or an empty list included. A key the mapping did not produce is emptied, not kept:
 * the scrape found nothing for it, so the example's placeholder (its mobile number, hours, English
 * address, extra socials, CV) must not survive. Only the owner-set theme assets keep the example's value.
 */
function mergeMapped(base: unknown, mapped: unknown, path: string): unknown {
  if (!isPlainObject(mapped) || !isPlainObject(base)) return mapped;
  const merged: JsonObject = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(mapped)])) {
    const keyPath = `${path}.${key}`;
    if (key in mapped) merged[key] = mergeMapped(base[key], mapped[key], keyPath);
    else if (OWNER_SET_PATHS.includes(keyPath)) merged[key] = base[key];
    else merged[key] = emptyLike(base[key], keyPath);
  }
  return merged;
}

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === "" || typeof value === "boolean" || (Array.isArray(value) && value.length === 0);
}

/**
 * The paths inside the mapped blocks where the merged document still holds a non-empty value of the example
 * that the mapping did not produce (owner-set theme assets excepted). Empty means no example data leaked.
 */
export function findExampleLeftovers(merged: unknown, example: unknown, mapped: unknown, path: string): string[] {
  if (OWNER_SET_PATHS.includes(path)) return [];
  if (mapped !== undefined && !isPlainObject(mapped)) return []; // a value the mapping produced
  if (isPlainObject(merged)) {
    const exampleObject = isPlainObject(example) ? example : {};
    const mappedObject = isPlainObject(mapped) ? mapped : {};
    return Object.entries(merged).flatMap(([key, value]) =>
      findExampleLeftovers(value, exampleObject[key], mappedObject[key], path ? `${path}.${key}` : key),
    );
  }
  const isSameAsExample = JSON.stringify(merged) === JSON.stringify(example);
  return !isEmptyValue(merged) && isSameAsExample ? [path] : [];
}

/** Finds the props of the first `type` section on the page with this `slug`. */
export function sectionProps(content: JsonObject, slug: string, type: string): JsonObject {
  const pages = content.pages as JsonObject[];
  const page = pages.find((candidate) => candidate.slug === slug);
  const section = (page?.sections as JsonObject[]).find((candidate) => candidate.type === type);
  return section?.props as JsonObject;
}

/** The mapping laid over a copy of the example: the way a scraped record fills a new site's content. */
export function mergeMappingOverExample(
  mapping: DoctorContentMapping,
  example: JsonObject = exampleContent(),
): JsonObject {
  const { aboutDoctor, ...blocks } = mapping;
  const merged: JsonObject = { ...example };
  // Only the blocks the mapping produces are merged key by key; pages, theme and the rest stay the example's.
  for (const [block, mapped] of Object.entries(blocks)) {
    merged[block] = mergeMapped(example[block], mapped, block);
  }
  // The title is mapped, and so is the biography (null: none is scraped). The example's biography and portrait
  // caption name another doctor, so they are emptied; the portrait file is an owner-set asset and stays.
  const about = sectionProps(merged, "about", "about-doctor");
  about.title = aboutDoctor.title;
  about.body = aboutDoctor.body ?? emptyLike(about.body, "about.body");
  about.portraitAlt = emptyLike(about.portraitAlt, "about.portraitAlt");
  return merged;
}
