import assert from "node:assert/strict";
import { test } from "node:test";
import { extractFollowerCount, parseCompactNumber } from "./_shared.js";

// classifyWebsiteCandidate's own tests live in core/detect-website.test.ts
// now that the classifier itself moved there (p02-08).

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
