import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyWebsiteCandidate, extractFollowerCount, parseCompactNumber } from "./_shared.js";

test("classifyWebsiteCandidate: null/missing is MAYBE, never NONE", () => {
  assert.equal(classifyWebsiteCandidate(null).verdict, "MAYBE");
  assert.equal(classifyWebsiteCandidate(undefined).verdict, "MAYBE");
});

test("classifyWebsiteCandidate: an unparseable URL is MAYBE", () => {
  assert.equal(classifyWebsiteCandidate("not a url").verdict, "MAYBE");
});

test("classifyWebsiteCandidate: aggregator/social/builder domains are NONE", () => {
  assert.equal(
    classifyWebsiteCandidate("https://www.e-food.gr/delivery/ilioupoli/x-1").verdict,
    "NONE",
  );
  assert.equal(classifyWebsiteCandidate("https://wolt.com/en/grc/venue/x").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.instagram.com/handle/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://www.facebook.com/handle/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://sites.business.site/").verdict, "NONE");
  assert.equal(classifyWebsiteCandidate("https://linktr.ee/handle").verdict, "NONE");
});

test("classifyWebsiteCandidate: a distinct owned domain is HAS", () => {
  const result = classifyWebsiteCandidate("https://www.example-clinic.gr/");
  assert.equal(result.verdict, "HAS");
  assert.match(result.reason, /example-clinic\.gr/);
});

test("parseCompactNumber handles plain, comma, and K/M suffixes", () => {
  assert.equal(parseCompactNumber("877"), 877);
  assert.equal(parseCompactNumber("3,799"), 3799);
  assert.equal(parseCompactNumber("122K"), 122_000);
  assert.equal(parseCompactNumber("1.2M"), 1_200_000);
  assert.equal(parseCompactNumber("not a number"), null);
});

test("extractFollowerCount reads Instagram-style og:description", () => {
  const description = "122K Followers, 8 Following, 3,799 Posts - See Instagram photos and videos";
  assert.equal(extractFollowerCount(description, "Followers"), 122_000);
});

test("extractFollowerCount reads Facebook-style og:description", () => {
  const description = "efood, Iráklion. 242,790 likes · 2,306 talking about this · 877 were here.";
  assert.equal(extractFollowerCount(description, "likes"), 242_790);
});

test("extractFollowerCount returns null when the keyword isn't present", () => {
  assert.equal(extractFollowerCount("nothing relevant here", "Followers"), null);
});
