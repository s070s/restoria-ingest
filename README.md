# restoria-ingest

A **local-only** discovery/ingestion tool (plan 02 of the `Restoria` planning pack) that
scrapes public listing sources (e-food, Wolt, Google, Instagram, Facebook, TikTok,
DoctorAnytime, Χρυσός Οδηγός, Vrisko) to feed template/seed content for Restoria's site
builder. Never deployed, never public, no cloud runtime, no CRM — see plan 02 §1/§7/§8 in
the sibling `Restoria` repo's (git-excluded, local-only) `plans/` folder for the full spec.

## Shape

```
src/
  adapters/            # one per source, same interface — filled in by p02-05/p02-06
  core/
    SourceAdapter.ts   # discover(area,vertical) / scrape(target) / detectWebsite(target)
    canonical.ts       # CanonicalBusiness (+ vertical-tagged catalog) — shared with templates
    browser.ts         # Playwright sessions, pacing, backoff, circuit-breaker
    dedupe.ts          # idempotency keys, upsert
    images.ts          # download + normalize (template sharp sizes)
  db/                  # local SQLite schema + queries
  worker.ts            # drains scrape_jobs one at a time, sleeps
playwright.config.ts
```

`core/SourceAdapter.ts`, `core/canonical.ts`, `core/browser.ts`, and `db/` are filled in
(p02-02/p02-03); `adapters/`, `dedupe.ts`, `images.ts`, and `worker.ts` are still placeholder
stubs — see each one's own docblock for which `plans/todos/p02-*` fills it in.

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
npm test        # node:test via tsx — unit tests only, no real network/browser
npm run typecheck
```
