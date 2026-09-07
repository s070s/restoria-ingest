import assert from "node:assert/strict";
import { test } from "node:test";
import { extractFacebookLikeCount } from "./facebook.js";
import { withFixturePage } from "./_test-helpers.js";

const FIXTURE_HTML = `
  <meta property="og:description" content="efood, Iráklion. 242,790 likes · 2,306 talking about this · 877 were here. ...">
`;

test("extractFacebookLikeCount reads the like count from og:description", async () => {
  const count = await withFixturePage(FIXTURE_HTML, extractFacebookLikeCount);
  assert.equal(count, 242_790);
});

test("extractFacebookLikeCount returns null when there is no og:description", async () => {
  const count = await withFixturePage("<div>nothing here</div>", extractFacebookLikeCount);
  assert.equal(count, null);
});
