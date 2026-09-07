/**
 * Shared fixture-page helper for adapter extractor tests (plan 02 §10:
 * "fixture-based unit tests ... no live network"). Loads a fixture HTML
 * string into a real Chromium page via `page.setContent` — the exact same
 * DOM a live `page.goto()` would produce, minus the network — so an
 * extractor tested this way is provably the same code path `scrape()`
 * runs in production, not a parallel reimplementation over a mocked DOM.
 *
 * Not itself a `*.test.ts` file, so `npm test`'s glob skips it.
 */

import { after } from "node:test";
import { chromium, type Browser, type Page } from "playwright";

let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  browserPromise ??= chromium.launch();
  return browserPromise;
}

// One Chromium instance per test *file* (each file runs in its own
// process under `node:test`) — closed once that file's tests finish.
after(async () => {
  if (!browserPromise) return;
  const browser = await browserPromise;
  await browser.close();
});

export async function withFixturePage<T>(
  html: string,
  fn: (page: Page) => Promise<T>,
): Promise<T> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    return await fn(page);
  } finally {
    await page.close();
  }
}
