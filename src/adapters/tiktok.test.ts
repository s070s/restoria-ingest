import assert from "node:assert/strict";
import { test } from "node:test";
import { extractTiktokFollowerCount } from "./tiktok.js";
import { withFixturePage } from "./_test-helpers.js";

// TikTok's documented (not independently re-verified — see this
// adapter's docblock) og:description shape.
const FIXTURE_HTML = `
  <meta property="og:description" content="45.2K Followers, 312 Following, 1.1M Likes - Watch the latest video">
`;

test("extractTiktokFollowerCount reads the follower count from og:description", async () => {
  const count = await withFixturePage(FIXTURE_HTML, extractTiktokFollowerCount);
  assert.equal(count, 45_200);
});

test("extractTiktokFollowerCount returns null when there is no og:description", async () => {
  const count = await withFixturePage("<div>nothing here</div>", extractTiktokFollowerCount);
  assert.equal(count, null);
});
