import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDoctoranytimeJsonLd } from "./doctoranytime.js";

// A trimmed, real shape captured 2026-09-07 from a live doctoranytime.gr
// profile; the name, phone, position and profile address are invented stand-ins.
const REAL_SHAPE_JSON_LD = [
  { "@type": "BreadcrumbList", itemListElement: [] },
  {
    "@type": "Physician",
    currenciesAccepted: "EUR",
    name: "Δειγματάκης Γιώργος",
    medicalSpecialty: "Optometric",
    telephone: "+302100000099",
    location: {
      "@type": "Place",
      geo: { "@type": "GeoCoordinates", latitude: "37.99000000000001", longitude: "23.730000000000001" },
    },
    aggregateRating: { reviewCount: 346, ratingCount: 346, bestRating: "10", worstRating: "0", ratingValue: "9.8" },
  },
];

test("parseDoctoranytimeJsonLd extracts the Physician block, ignoring BreadcrumbList", () => {
  const fields = parseDoctoranytimeJsonLd(REAL_SHAPE_JSON_LD);
  assert.equal(fields.name, "Δειγματάκης Γιώργος");
  assert.equal(fields.specialty, "Optometric");
  assert.equal(fields.phone, "+302100000099");
  assert.equal(fields.lat, 37.99000000000001);
  assert.equal(fields.lng, 23.730000000000001);
  assert.equal(fields.ratingValue, 9.8);
  assert.equal(fields.reviewCount, 346);
});

test("parseDoctoranytimeJsonLd returns all-null when no Physician block is present", () => {
  const fields = parseDoctoranytimeJsonLd([{ "@type": "BreadcrumbList", itemListElement: [] }]);
  assert.equal(fields.name, null);
  assert.equal(fields.phone, null);
  assert.equal(fields.lat, null);
  assert.equal(fields.ratingValue, null);
});
