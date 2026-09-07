import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeDedupeKey,
  isProspect,
  mergeSourcedField,
  nextSeenTimestamps,
  normalizeName,
} from "./dedupe.js";

test("normalizeName strips diacritics and case", () => {
  assert.equal(normalizeName("Ο Υμηττός"), normalizeName("ο υμηττος"));
});

test("normalizeName drops punctuation and collapses whitespace", () => {
  assert.equal(normalizeName("Café-Bar!"), "cafe bar");
  assert.equal(normalizeName("  Ο   Υμηττός  "), normalizeName("Ο Υμηττός"));
});

test("computeDedupeKey prefers place_id when present", () => {
  const key = computeDedupeKey({ placeId: "abc123", name: "X", area: "Y", address: "Z" });
  assert.deepEqual(key, { kind: "place_id", value: "abc123" });
});

test("computeDedupeKey falls back to normalized name+address+area, stable across case/whitespace", () => {
  const a = computeDedupeKey({ name: "Ο Υμηττός", address: "Οδός 1", area: "Ηλιούπολη" });
  const b = computeDedupeKey({ name: "  ο   υμηττος  ", address: "οδος 1", area: "ηλιουπολη" });
  assert.deepEqual(a, b);
});

test("computeDedupeKey without an address still produces a stable slug", () => {
  const a = computeDedupeKey({ name: "Dr. X", area: "Athens" });
  const b = computeDedupeKey({ name: "dr x", area: "athens" });
  assert.deepEqual(a, b);
});

test("nextSeenTimestamps keeps firstSeenAt and bumps lastSeenAt", () => {
  const existing = { firstSeenAt: "2026-01-01T00:00:00Z", lastSeenAt: "2026-01-02T00:00:00Z" };
  const next = nextSeenTimestamps(existing, "2026-06-01T00:00:00Z");
  assert.equal(next.firstSeenAt, "2026-01-01T00:00:00Z");
  assert.equal(next.lastSeenAt, "2026-06-01T00:00:00Z");
});

test("nextSeenTimestamps sets both timestamps for a first-seen business", () => {
  const next = nextSeenTimestamps(null, "2026-01-01T00:00:00Z");
  assert.deepEqual(next, { firstSeenAt: "2026-01-01T00:00:00Z", lastSeenAt: "2026-01-01T00:00:00Z" });
});

test("isProspect is true for NONE/MAYBE and false once verdicted HAS or unclassified", () => {
  assert.equal(isProspect("NONE"), true);
  assert.equal(isProspect("MAYBE"), true);
  assert.equal(isProspect("HAS"), false);
  assert.equal(isProspect(null), false);
});

test("mergeSourcedField picks the higher-priority source regardless of argument order", () => {
  const priority = ["google", "efood"];
  const fromGoogle = {
    value: "2101234567",
    provenance: { source: "google", scrapedAt: "2026-01-01T00:00:00Z" },
  };
  const fromEfood = {
    value: "2109999999",
    provenance: { source: "efood", scrapedAt: "2026-06-01T00:00:00Z" },
  };
  assert.equal(mergeSourcedField(fromGoogle, fromEfood, priority), fromGoogle);
  assert.equal(mergeSourcedField(fromEfood, fromGoogle, priority), fromGoogle);
});

test("mergeSourcedField falls back to the newer scrape when neither source is ranked", () => {
  const older = { value: "a", provenance: { source: "unranked1", scrapedAt: "2026-01-01T00:00:00Z" } };
  const newer = { value: "b", provenance: { source: "unranked2", scrapedAt: "2026-06-01T00:00:00Z" } };
  assert.equal(mergeSourcedField(older, newer, []), newer);
  assert.equal(mergeSourcedField(newer, older, []), newer);
});

test("mergeSourcedField returns whichever side is present when the other is null", () => {
  const value = { value: "x", provenance: { source: "google", scrapedAt: "2026-01-01T00:00:00Z" } };
  assert.equal(mergeSourcedField(value, null, []), value);
  assert.equal(mergeSourcedField(null, value, []), value);
  assert.equal(mergeSourcedField(null, null, []), null);
});
