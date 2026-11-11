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

/**
 * Lays a mapped block over `base`, key by key. Whatever the mapping produced replaces the base value, a
 * null, an empty text or an empty list included: the scrape found nothing, so the example's placeholder
 * must not survive. Only keys the mapping does not produce keep the base value.
 */
function mergeMapped(base: unknown, mapped: unknown): unknown {
  if (!isPlainObject(mapped) || !isPlainObject(base)) return mapped;
  const merged: JsonObject = { ...base };
  for (const [key, value] of Object.entries(mapped)) {
    merged[key] = mergeMapped(base[key], value);
  }
  return merged;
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
  const merged = mergeMapped(example, blocks) as JsonObject;
  // Only the title is mapped; the biography and the portrait stay the example's.
  const about = sectionProps(merged, "about", "about-doctor");
  about.title = aboutDoctor.title;
  return merged;
}
