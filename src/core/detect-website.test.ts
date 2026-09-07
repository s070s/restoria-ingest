import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyWebsiteCandidate, combineWebsiteVerdicts } from "./detect-website.js";

test("classifyWebsiteCandidate: null/missing is MAYBE, never NONE", () => {
  assert.equal(classifyWebsiteCandidate(null).verdict, "MAYBE");
  assert.equal(classifyWebsiteCandidate(undefined).verdict, "MAYBE");
});

test("classifyWebsiteCandidate: an unparseable URL is MAYBE", () => {
  assert.equal(classifyWebsiteCandidate("not a url").verdict, "MAYBE");
});

// The four plan 02 §10 fixtures, verbatim.

test("fixture: an owned domain -> HAS", () => {
  const result = classifyWebsiteCandidate("https://www.example-clinic.gr/");
  assert.equal(result.verdict, "HAS");
  assert.match(result.reason, /example-clinic\.gr/);
});

test("fixture: an efood-only business -> NONE", () => {
  const result = classifyWebsiteCandidate(
    "https://www.e-food.gr/delivery/ilioupoli/psitopoleio-o-ymittos-8568900",
  );
  assert.equal(result.verdict, "NONE");
});

test("fixture: a business.site-flagged business -> NONE", () => {
  const result = classifyWebsiteCandidate("https://example-business.business.site/");
  assert.equal(result.verdict, "NONE");
});

test("fixture: a doctor whose only link is doctoranytime -> NONE", () => {
  const result = classifyWebsiteCandidate(
    "https://www.doctoranytime.gr/d/Ofthalmiatros/deigmatakis-giorgos",
  );
  assert.equal(result.verdict, "NONE");
});

test("classifyWebsiteCandidate: other aggregator/social/link-in-bio domains -> NONE", () => {
  assert.equal(classifyWebsiteCandidate("https://wolt.com/en/grc/venue/x").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.instagram.com/handle/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.facebook.com/handle/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://linktr.ee/handle").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.xo.gr/profile/profile-1/el/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.vrisko.gr/advdetails/abc").verdict, "NONE");
});

test("combineWebsiteVerdicts: the first non-MAYBE candidate wins", () => {
  const result = combineWebsiteVerdicts([null, "https://www.example-clinic.gr/", "https://wolt.com/x"]);
  assert.equal(result.verdict, "HAS");
});

test("combineWebsiteVerdicts: a later NONE does not override an earlier HAS", () => {
  const result = combineWebsiteVerdicts(["https://www.example-clinic.gr/", "https://wolt.com/x"]);
  assert.equal(result.verdict, "HAS");
});

test("combineWebsiteVerdicts: all-MAYBE candidates fall back to MAYBE", () => {
  const result = combineWebsiteVerdicts([null, undefined, "not a url"]);
  assert.equal(result.verdict, "MAYBE");
});

test("combineWebsiteVerdicts: an empty candidate list is MAYBE", () => {
  assert.equal(combineWebsiteVerdicts([]).verdict, "MAYBE");
});
