import assert from "node:assert/strict";
import { test } from "node:test";
import { extractGooglePlaceFields } from "./google.js";
import { withFixturePage } from "./_test-helpers.js";

const FIXTURE_HTML = `
  <div data-attrid="title">Ιατρείο Δρ Παπαδόπουλος</div>
  <div data-attrid="kc:/collection/knowledge_panels/has_phone:phone">2109901234</div>
  <span data-attrid="kc:/local:third party url">
    <a href="https://www.doctoranytime.gr/d/Kardiologos/papadopoulos-nikos">doctoranytime.gr</a>
  </span>
  <a href="https://www.google.com/maps/place/Foo/@37.937654,23.756325,17z/data=xyz">Δείτε στο Google Maps</a>
`;

test("extractGooglePlaceFields reads name, phone, website field, and maps coords", async () => {
  const fields = await withFixturePage(FIXTURE_HTML, extractGooglePlaceFields);
  assert.equal(fields.name, "Ιατρείο Δρ Παπαδόπουλος");
  assert.equal(fields.phone, "2109901234");
  assert.equal(
    fields.websiteUrl,
    "https://www.doctoranytime.gr/d/Kardiologos/papadopoulos-nikos",
  );
  assert.equal(
    fields.googleMapsUrl,
    "https://www.google.com/maps/place/Foo/@37.937654,23.756325,17z/data=xyz",
  );
  assert.equal(fields.lat, 37.937654);
  assert.equal(fields.lng, 23.756325);
});

test("extractGooglePlaceFields returns nulls when the panel is missing fields", async () => {
  const fields = await withFixturePage("<div>no panel here</div>", extractGooglePlaceFields);
  assert.equal(fields.name, null);
  assert.equal(fields.phone, null);
  assert.equal(fields.websiteUrl, null);
  assert.equal(fields.googleMapsUrl, null);
  assert.equal(fields.lat, null);
  assert.equal(fields.lng, null);
});

test("a website field that is itself a directory-profile link classifies as NONE end-to-end", async () => {
  const { classifyWebsiteCandidate } = await import("./_shared.js");
  const fields = await withFixturePage(FIXTURE_HTML, extractGooglePlaceFields);
  const verdict = classifyWebsiteCandidate(fields.websiteUrl);
  assert.equal(verdict.verdict, "NONE");
});
