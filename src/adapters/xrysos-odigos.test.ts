import assert from "node:assert/strict";
import { test } from "node:test";
import { extractXoWebsiteHref, parseXoTitlePhone } from "./xrysos-odigos.js";
import { withFixturePage } from "./_test-helpers.js";

test("parseXoTitlePhone pulls the 10-digit phone out of a real-shape <title>", () => {
  const title = "ΠΑΡΑΔΕΙΓΜΑΤΟΣ ΕΛΕΝΗ Οφθαλμίατρος | Βόλος (Κέντρο) | 2421000000 | xo.gr";
  assert.equal(parseXoTitlePhone(title), "2421000000");
});

test("parseXoTitlePhone returns null when no 10-digit run is present", () => {
  assert.equal(parseXoTitlePhone("Some Doctor | xo.gr"), null);
});

test("extractXoWebsiteHref finds an <a> whose visible text is 'Website'", async () => {
  const html = `<a href="https://example-clinic.gr/">Website</a>`;
  const href = await withFixturePage(html, extractXoWebsiteHref);
  assert.equal(href, "https://example-clinic.gr/");
});

test("extractXoWebsiteHref returns null when no such link is present", async () => {
  const href = await withFixturePage("<a href='https://example.com'>Δρομολόγηση</a>", extractXoWebsiteHref);
  assert.equal(href, null);
});
