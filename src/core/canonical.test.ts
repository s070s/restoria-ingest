import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_VERTICAL, isVertical, toDoctorContent } from "./canonical.js";
import type { CanonicalBusiness, DoctorContentMapping } from "./canonical.js";

export function doctorFixture(): CanonicalBusiness {
  return {
    vertical: "doctor",
    placeId: null,
    name: "Δρ. Ιωάννης Παπαδόπουλος",
    nameNorm: "dr ioannis papadopoulos",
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
      doctoranytime: "https://www.doctoranytime.gr/d/Ourologos/papadopoulos",
      google: "https://www.google.com/search?q=papadopoulos+urologist",
      googleMaps: "https://www.google.com/maps/place/papadopoulos/@37.99,23.73,17z",
      xrysosOdigos: "https://www.xo.gr/profile/profile-999/el/",
      vrisko: "https://www.vrisko.gr/advdetails/xyz",
      instagram: "https://www.instagram.com/papadopoulos_urology",
      linkedin: "https://www.linkedin.com/in/papadopoulos-urology",
    },
    firstSeenAt: "2026-08-01T00:00:00Z",
    lastSeenAt: "2026-09-07T00:00:00Z",
    catalog: {
      doctorName: { el: "Δρ. Ιωάννης Παπαδόπουλος", en: "" },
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

test("toDoctorContent maps identity/contact/presence/practice into content.json shape", () => {
  const mapped = toDoctorContent(doctorFixture());
  assert.equal(mapped.identity.name.el, "Δρ. Ιωάννης Παπαδόπουλος");
  assert.equal(mapped.contact.phone, "+302100000099");
  assert.equal(mapped.contact.address.full, ""); // no address was scraped in this fixture
  assert.deepEqual(
    Object.keys(mapped.presence).sort(),
    ["doctoranytime", "google", "googleMaps", "vrisko", "xrysosOdigos"],
  );
  assert.equal(mapped.practice.doctorName.el, "Δρ. Ιωάννης Παπαδόπουλος");
  assert.equal(mapped.practice.specialty.el, "Ουρολόγος");
  assert.equal(mapped.practice.credentials.length, 1);
  assert.equal(mapped.practice.services.length, 1);
  assert.deepEqual(mapped.practice.insurance, ["ΕΟΠΥΥ"]);
  assert.equal(mapped.practice.registrationNo, null);
  assert.deepEqual(mapped.practice.expertise, []);
});

test("toDoctorContent maps scraped address and coordinates when present", () => {
  const business = doctorFixture();
  business.address = { value: "Λεωφόρος Ειρήνης 12", provenance: { source: "google", scrapedAt: "2026-09-07T00:00:00Z" } };
  business.coords = { value: { lat: 37.99, lng: 23.73 }, provenance: { source: "google", scrapedAt: "2026-09-07T00:00:00Z" } };
  const mapped = toDoctorContent(business);
  assert.equal(mapped.contact.address.full, "Λεωφόρος Ειρήνης 12");
  assert.equal(mapped.contact.address.area, "Νέος Κόσμος");
  assert.deepEqual(mapped.contact.coords, { lat: 37.99, lng: 23.73 });
});

test("toDoctorContent claims a domain only when the verdict is HAS", () => {
  const business = doctorFixture();
  assert.equal(toDoctorContent(business).identity.domain, null); // MAYBE never claims a domain
  business.websiteVerdict = "HAS";
  business.websiteUrl = "https://www.example-clinic.gr";
  assert.equal(toDoctorContent(business).identity.domain, "https://www.example-clinic.gr");
});

test("isVertical accepts only supported verticals and the default is doctor", () => {
  assert.equal(DEFAULT_VERTICAL, "doctor");
  assert.equal(isVertical("doctor"), true);
  assert.equal(isVertical("clinic"), false);
});

// --- merge over the engine's doctor example (plan 17 / RS-p17-10) ---

/** Same shape as `doctor.content.json`; read as plain JSON so this repo imports nothing from the engine. */
type JsonObject = { [key: string]: unknown };

/** A copy of the engine's doctor example (`../Restoria/content/examples/doctor.content.json`). */
function exampleContent(): JsonObject {
  return JSON.parse(readFileSync(new URL("./fixtures/doctor.content.json", import.meta.url), "utf8")) as JsonObject;
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What a scrape did not find: null, an empty text, or an empty list. It never overwrites the base. */
function isNotFound(value: unknown): boolean {
  return value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}

/** Lays the found values of `found` over `base`, key by key; whatever was not found keeps the base value. */
function mergeFound(base: unknown, found: unknown): unknown {
  if (isNotFound(found)) return base;
  if (!isPlainObject(found) || !isPlainObject(base)) return found;
  const merged: JsonObject = { ...base };
  for (const [key, value] of Object.entries(found)) {
    merged[key] = mergeFound(base[key], value);
  }
  return merged;
}

/** Finds the props of the first `type` section on the page with this `slug`. */
function sectionProps(content: JsonObject, slug: string, type: string): JsonObject {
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
  const merged = mergeFound(example, blocks) as JsonObject;
  const about = sectionProps(merged, "about", "about-doctor");
  Object.assign(about, mergeFound(about, aboutDoctor));
  return merged;
}

export function ratingFixture() {
  return {
    average: 4.7,
    count: 31,
    reviews: [
      {
        author: "Ελένη Μ.",
        stars: 5,
        text: "Εξαιρετικός γιατρός.",
        originalDate: "πριν από 2 μήνες",
        sourceUrl: "https://www.google.com/maps/reviews/data=!4m8!14m7!1m6",
        source: "Google",
      },
    ],
  };
}

test("toDoctorContent adds the LinkedIn link, the reviews with their source and the about-doctor title", () => {
  const business = doctorFixture();
  const mapped = toDoctorContent(business, ratingFixture());
  assert.equal(mapped.contact.socials.linkedin, business.presence.linkedin);
  assert.equal(mapped.contact.socials.instagram, business.presence.instagram);
  assert.equal(mapped.contact.socials.facebook, null);
  assert.equal(mapped.contact.socials.tiktok, null);
  assert.equal(mapped.rating?.average, 4.7);
  assert.equal(mapped.rating?.count, 31);
  assert.equal(mapped.rating?.featuredReviews[0].source, "Google");
  assert.deepEqual(mapped.aboutDoctor.title, { el: "Δρ. Ιωάννης Παπαδόπουλος", en: "" });
  assert.equal(mapped.aboutDoctor.body, null); // no source scrapes a biography text
});

test("toDoctorContent without a reviews scrape leaves the rating out", () => {
  assert.equal(toDoctorContent(doctorFixture()).rating, null);
});

test("a scraped record merged over the engine's doctor example keeps every link found and leaves the rest unchanged", () => {
  const example = exampleContent();
  const business = doctorFixture();
  const merged = mergeMappingOverExample(toDoctorContent(business, ratingFixture()));

  // every presence link found is kept (the social ones live in `contact.socials`, below)
  const presenceKeys = ["doctoranytime", "google", "googleMaps", "vrisko", "xrysosOdigos"] as const;
  for (const key of presenceKeys) {
    assert.equal((merged.presence as JsonObject)[key], business.presence[key], `presence.${key}`);
  }
  const contact = merged.contact as JsonObject;
  const socials = contact.socials as JsonObject;
  assert.equal(socials.linkedin, business.presence.linkedin);
  assert.equal(socials.instagram, business.presence.instagram);

  // fields the scrape did not find stay as the example has them
  const exampleContact = example.contact as JsonObject;
  const exampleSocials = exampleContact.socials as JsonObject;
  assert.equal(socials.facebook, exampleSocials.facebook);
  assert.equal(socials.tiktok, exampleSocials.tiktok);
  assert.equal((contact.address as JsonObject).street, (exampleContact.address as JsonObject).street);
  assert.deepEqual(contact.coords, exampleContact.coords);
  assert.equal(contact.email, exampleContact.email);
  const practice = merged.practice as JsonObject;
  const examplePractice = example.practice as JsonObject;
  assert.deepEqual(practice.expertise, examplePractice.expertise);
  assert.equal(practice.medicalSpecialty, examplePractice.medicalSpecialty);

  // what the scrape did find is written, in the English half only where it found one
  assert.equal(contact.phone, "+302100000099");
  const rating = merged.rating as JsonObject;
  const featured = rating.featuredReviews as JsonObject[];
  assert.equal(featured.length, 1);
  assert.equal(featured[0].source, "Google");
  assert.equal(rating.asOf, (example.rating as JsonObject).asOf);

  const about = sectionProps(merged, "about", "about-doctor");
  const exampleAbout = sectionProps(example, "about", "about-doctor");
  assert.equal((about.title as JsonObject).el, "Δρ. Ιωάννης Παπαδόπουλος");
  assert.equal((about.title as JsonObject).en, (exampleAbout.title as JsonObject).en);
  assert.deepEqual(about.body, exampleAbout.body);
  assert.equal(about.portrait, exampleAbout.portrait);
});
