# restoria-ingest

A **local-only** discovery/ingestion tool (plan 02 of the `Restoria` planning pack) that
scrapes public listing sources (e-food, Wolt, Google, Instagram, Facebook, TikTok,
DoctorAnytime, Χρυσός Οδηγός, Vrisko) to feed template/seed content for Restoria's site
builder. Never deployed, never public, no cloud runtime, no CRM — see plan 02 §1/§7/§8 in
the sibling `Restoria` repo's (git-excluded, local-only) `plans/` folder for the full spec.

## Shape

```
src/
  adapters/            # one per source, same interface
  core/
    SourceAdapter.ts   # discover(area,vertical) / scrape(target) / detectWebsite(target)
    canonical.ts       # CanonicalBusiness (+ vertical-tagged catalog + content.json mapping)
    browser.ts         # Playwright sessions, pacing, backoff, circuit-breaker
    dedupe.ts          # idempotency keys, upsert
    images.ts          # download + normalize (template sharp sizes)
    detect-website.ts  # NONE/MAYBE/HAS website-verdict heuristic
  db/                  # local SQLite schema + queries
  worker.ts            # drains scrape_jobs one at a time, sleeps
playwright.config.ts
```

Every `core/` module, `db/`, and all nine `adapters/*.ts` are filled in (p02-02 through
p02-08); only `worker.ts` is still a placeholder stub — see its own docblock (`p02-07`).

## Principles (plan 02 §2)

Slow, human, invisible: a real browser, one target at a time, randomized delays, throwaway
accounts, never parallel. This tool is not a critical-path dependency for provisioning a
site — Restoria's own intake form is the real content source; a scrape is optional seed data.

## Setup

```bash
npm install
npx playwright install chromium
```

## Test

```bash
npm test        # node:test via tsx — no live network, but adapter extractor
                 # tests do launch a real headless Chromium against fixture HTML
                 # (page.setContent, no navigation) for parity with production
npm run typecheck
```
