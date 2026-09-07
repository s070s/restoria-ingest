import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWoltVenuePayload } from "./wolt.js";

test("parseWoltVenuePayload maps name/address and [lng, lat] coordinates", () => {
  const fields = parseWoltVenuePayload({
    venue: {
      name: "Ψητοπωλείο ο Υμηττός",
      address: "Λεωφόρος Ειρήνης 12, Ηλιούπολη",
      location: { coordinates: [23.756325, 37.937654] },
    },
  });
  assert.equal(fields.name, "Ψητοπωλείο ο Υμηττός");
  assert.equal(fields.address, "Λεωφόρος Ειρήνης 12, Ηλιούπολη");
  assert.equal(fields.lat, 37.937654);
  assert.equal(fields.lng, 23.756325);
});

test("parseWoltVenuePayload returns all-null for an empty/missing payload", () => {
  const fields = parseWoltVenuePayload({});
  assert.equal(fields.name, null);
  assert.equal(fields.lat, null);
  assert.equal(fields.lng, null);
  assert.equal(fields.address, null);
});
