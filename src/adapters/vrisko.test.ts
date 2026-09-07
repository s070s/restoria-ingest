import assert from "node:assert/strict";
import { test } from "node:test";
import { extractVriskoWebsiteHref, parseVriskoPhone } from "./vrisko.js";
import { withFixturePage } from "./_test-helpers.js";

test("parseVriskoPhone pulls a 10-digit run out of page text", () => {
  assert.equal(parseVriskoPhone("Τηλέφωνο: 2421000000 - καλέστε τώρα"), "2421000000");
});

test("parseVriskoPhone returns null when no 10-digit run is present", () => {
  assert.equal(parseVriskoPhone("no phone here"), null);
});

test("extractVriskoWebsiteHref finds an <a> whose visible text is 'Website'", async () => {
  const html = `<a href="https://example-clinic.gr/">Website</a>`;
  const href = await withFixturePage(html, extractVriskoWebsiteHref);
  assert.equal(href, "https://example-clinic.gr/");
});

test("extractVriskoWebsiteHref returns null when no such link is present", async () => {
  const href = await withFixturePage("<a href='https://example.com'>Χάρτης</a>", extractVriskoWebsiteHref);
  assert.equal(href, null);
});
