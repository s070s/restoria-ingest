import assert from "node:assert/strict";
import { test } from "node:test";
import { extractInstagramFollowerCount } from "./instagram.js";
import { withFixturePage } from "./_test-helpers.js";

const FIXTURE_HTML = `
  <meta property="og:description" content="122K Followers, 8 Following, 3,799 Posts - See Instagram photos and videos from efood (@efoodgr)">
`;

test("extractInstagramFollowerCount reads the follower count from og:description", async () => {
  const count = await withFixturePage(FIXTURE_HTML, extractInstagramFollowerCount);
  assert.equal(count, 122_000);
});

test("extractInstagramFollowerCount returns null when there is no og:description", async () => {
  const count = await withFixturePage("<div>nothing here</div>", extractInstagramFollowerCount);
  assert.equal(count, null);
});
