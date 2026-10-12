import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_VERTICAL, isVertical, toDoctorContent } from "./canonical.js";
import type { CanonicalBusiness } from "./canonical.js";

function doctorFixture(): CanonicalBusiness {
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
