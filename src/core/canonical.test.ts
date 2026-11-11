import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_VERTICAL, isVertical, toDoctorContent } from "./canonical.js";
import { doctorFixture, exampleContent, findExampleLeftovers, FIXTURE_DOCTOR_NAME, mergeMappingOverExample, ratingFixture, sectionProps } from "./_test-helpers.js";
import type { JsonObject } from "./_test-helpers.js";

/** The moment the reviews were captured; the rating's `asOf` is its date part. */
const CAPTURED_AT = "2026-09-07T10:30:00.000Z";

test("toDoctorContent maps identity/contact/presence/practice into content.json shape", () => {
  const mapped = toDoctorContent(doctorFixture());
  assert.equal(mapped.identity.name.el, FIXTURE_DOCTOR_NAME);
  assert.equal(mapped.contact.phone, "+302100000099");
  assert.equal(mapped.contact.address.full, ""); // no address was scraped in this fixture
  assert.deepEqual(
    Object.keys(mapped.presence).sort(),
    ["doctoranytime", "google", "googleMaps", "vrisko", "xrysosOdigos"],
  );
  assert.equal(mapped.practice.doctorName.el, FIXTURE_DOCTOR_NAME);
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

test("toDoctorContent adds the LinkedIn link, the capture date, the reviews as candidates and the about-doctor title", () => {
  const business = doctorFixture();
  const mapped = toDoctorContent(business, ratingFixture(), CAPTURED_AT);
  assert.equal(mapped.contact.socials.linkedin, business.presence.linkedin);
  assert.equal(mapped.contact.socials.instagram, business.presence.instagram);
  assert.equal(mapped.contact.socials.facebook, null);
  assert.equal(mapped.contact.socials.tiktok, null);
  assert.equal(mapped.rating?.average, 4.7);
  assert.equal(mapped.rating?.count, 31);
  assert.equal(mapped.rating?.asOf, "2026-09-07");
  assert.deepEqual(mapped.rating?.featuredReviews, []); // the owner chooses these; a scrape never writes them
  assert.equal(mapped.rating?.candidates.length, 1);
  assert.equal(mapped.rating?.candidates[0].source, "Google");
  assert.equal(mapped.rating?.candidates[0].author, "Ελένη Μ.");
  assert.deepEqual(mapped.aboutDoctor.title, { el: FIXTURE_DOCTOR_NAME, en: "" });
  assert.equal(mapped.aboutDoctor.body, null); // no source scrapes a biography text
});

test("toDoctorContent without a reviews scrape leaves the rating out", () => {
  assert.equal(toDoctorContent(doctorFixture()).rating, null);
});

test("toDoctorContent refuses a reviews scrape without a capture date (no writer may invent asOf)", () => {
  assert.throws(() => toDoctorContent(doctorFixture(), ratingFixture()), /capture/);
});

test("toDoctorContent refuses a capture date that is not a date", () => {
  assert.throws(() => toDoctorContent(doctorFixture(), ratingFixture(), "not-a-date"), /not a valid date/);
});

test("a scraped record merged over the engine's doctor example overwrites every mapped field, even with null or empty, and keeps only the blocks the mapping does not produce", () => {
  const example = exampleContent();
  const business = doctorFixture();
  const merged = mergeMappingOverExample(toDoctorContent(business, ratingFixture(), CAPTURED_AT));

  // every presence link found is kept (the social ones live in `contact.socials`, below)
  const presenceKeys = ["doctoranytime", "google", "googleMaps", "vrisko", "xrysosOdigos"] as const;
  for (const key of presenceKeys) {
    assert.equal((merged.presence as JsonObject)[key], business.presence[key], `presence.${key}`);
  }
  const contact = merged.contact as JsonObject;
  const socials = contact.socials as JsonObject;
  assert.equal(socials.linkedin, business.presence.linkedin);
  assert.equal(socials.instagram, business.presence.instagram);

  // what the scrape did not find is null or empty, not the example's placeholder
  assert.equal(socials.facebook, null);
  assert.equal(socials.tiktok, null);
  assert.equal(contact.email, null);
  assert.equal((contact.address as JsonObject).street, "");
  assert.equal((contact.address as JsonObject).full, "");
  assert.equal(contact.coords, null);
  const practice = merged.practice as JsonObject;
  assert.deepEqual(practice.expertise, []);
  assert.equal(practice.registrationNo, null);
  assert.equal((practice.doctorName as JsonObject).el, FIXTURE_DOCTOR_NAME);
  assert.equal((practice.doctorName as JsonObject).en, "");

  // what the scrape did find is written
  assert.equal(contact.phone, "+302100000099");
  const rating = merged.rating as JsonObject;
  assert.equal(rating.asOf, "2026-09-07");
  assert.deepEqual(rating.featuredReviews, []);
  assert.equal((rating.candidates as JsonObject[]).length, 1);
  assert.equal((rating.candidates as JsonObject[])[0].source, "Google");

  const about = sectionProps(merged, "about", "about-doctor");
  const exampleAbout = sectionProps(example, "about", "about-doctor");
  assert.deepEqual(about.title, { el: FIXTURE_DOCTOR_NAME, en: "" });

  // blocks and props the mapping does not produce stay the example's
  assert.deepEqual(merged.site, example.site);
  assert.deepEqual(about.body, { el: "", en: "" }); // the example biography must not stay under the scraped name
  assert.deepEqual(about.portraitAlt, { el: "", en: "" });
  assert.equal(about.portrait, exampleAbout.portrait);
  assert.equal(practice.medicalSpecialty, null); // the mapping has no specialty enum value; the example's must not stay
});

/** The example values still in the merged document inside the blocks the mapping produces (pages, theme, … stay the example's). */
function leftoversInBlocks(merged: JsonObject, example: JsonObject, blocks: JsonObject): string[] {
  return Object.keys(blocks).flatMap((block) => findExampleLeftovers(merged[block], example[block], blocks[block], block));
}

test("no example value survives in the mapped blocks unless the mapping produced it or the owner sets it", () => {
  const example = exampleContent();
  const cases = [
    toDoctorContent(doctorFixture(), ratingFixture(), CAPTURED_AT),
    toDoctorContent(doctorFixture(), { ...ratingFixture(), reviews: [] }, CAPTURED_AT),
    toDoctorContent(doctorFixture()),
  ];
  for (const mapping of cases) {
    const merged = mergeMappingOverExample(mapping);
    const { aboutDoctor: _aboutDoctor, ...blocks } = mapping;
    assert.deepEqual(leftoversInBlocks(merged, example, blocks), []);
  }
});

test("the walk for example leftovers does flag a value the mapping did not produce", () => {
  const example = exampleContent();
  const mapping = toDoctorContent(doctorFixture(), ratingFixture(), CAPTURED_AT);
  const { aboutDoctor: _aboutDoctor, ...blocks } = mapping;
  const leaky = mergeMappingOverExample(mapping);
  (leaky.contact as JsonObject).mobile = (example.contact as JsonObject).mobile; // the leak to catch
  assert.deepEqual(leftoversInBlocks(leaky, example, blocks), ["contact.mobile"]);
});

test("no example biography or portrait caption survives in the about-doctor props, and the walk flags one that does", () => {
  const example = exampleContent();
  const exampleAbout = sectionProps(example, "about", "about-doctor");
  const mapping = toDoctorContent(doctorFixture(), ratingFixture(), CAPTURED_AT);
  const merged = mergeMappingOverExample(mapping);
  const about = sectionProps(merged, "about", "about-doctor");
  const leftovers = (props: JsonObject): string[] =>
    ["body", "portraitAlt"].flatMap((key) => findExampleLeftovers(props[key], exampleAbout[key], undefined, `about.${key}`));
  assert.deepEqual(leftovers(about), []);
  assert.deepEqual(leftovers({ ...about, body: exampleAbout.body }), ["about.body.el", "about.body.en"]);
});

test("the keys the mapping lacks are emptied in the schema's own empty form; the owner-set theme assets stay", () => {
  const example = exampleContent();
  const merged = mergeMappingOverExample(toDoctorContent(doctorFixture(), ratingFixture(), CAPTURED_AT));
  const identity = merged.identity as JsonObject;
  const contact = merged.contact as JsonObject;
  const practice = merged.practice as JsonObject;
  assert.deepEqual(identity.brandLine, { el: "", en: "" });
  assert.equal(identity.seoSiteName, null);
  assert.deepEqual(identity.logo, (example.identity as JsonObject).logo);
  assert.deepEqual(identity.icons, (example.identity as JsonObject).icons);
  assert.equal(identity.noindex, (example.identity as JsonObject).noindex);
  assert.equal(contact.mobile, null);
  assert.deepEqual(contact.hours, []);
  assert.equal((contact.address as JsonObject).streetEn, "");
  const socials = contact.socials as JsonObject;
  for (const key of ["youtube", "x", "threads", "pinterest"]) assert.equal(socials[key], null, key);
  assert.equal(practice.medicalSpecialty, null);
  assert.deepEqual((practice.cv as JsonObject).education, []);
  assert.deepEqual((practice.cv as JsonObject).memberships, []);
});

test("a scrape with no reviews leaves no example review behind, and no scrape at all clears the example's rating", () => {
  const noReviews = { ...ratingFixture(), reviews: [] };
  const merged = mergeMappingOverExample(toDoctorContent(doctorFixture(), noReviews, CAPTURED_AT));
  const rating = merged.rating as JsonObject;
  assert.deepEqual(rating.candidates, []);
  assert.deepEqual(rating.featuredReviews, []);

  const withoutScrape = mergeMappingOverExample(toDoctorContent(doctorFixture()));
  assert.equal(withoutScrape.rating, null);
});
