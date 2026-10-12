import assert from "node:assert/strict";
import { test } from "node:test";
import { extractFacebookLikeCount } from "./facebook.js";
import { withFixturePage } from "./_test-helpers.js";

const FIXTURE_HTML = `
  <meta property="og:description" content="Dr Example, Athens. 1,290 likes · 31 talking about this · 5 were here. ...">
`;

test("extractFacebookLikeCount reads the like count from og:description", async () => {
  const count = await withFixturePage(FIXTURE_HTML, extractFacebookLikeCount);
  assert.equal(count, 1_290);
});

test("extractFacebookLikeCount returns null when there is no og:description", async () => {
  const count = await withFixturePage("<div>nothing here</div>", extractFacebookLikeCount);
  assert.equal(count, null);
});
