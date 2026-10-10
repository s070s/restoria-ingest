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

Every module above is filled in (p02-02 through p02-08) — no placeholder stubs remain.

## Principles (plan 02 §2)

Slow, human, invisible: a real browser, one target at a time, randomized delays, throwaway
accounts, never parallel. Every adapter navigates through `gotoGuarded` (`core/browser.ts`): a 429,
a CAPTCHA page or an "unusual traffic" page pauses that source for 6 h (its circuit breaker); waiting never uses up a job's retries. A job that
fails 5 times (`MAX_ATTEMPTS` in `worker.ts`) is marked failed and never retried automatically. This tool is not a critical-path dependency for provisioning a
site — Restoria's own intake form is the real content source; a scrape is optional seed data.

## Setup

```bash
npm install
npx playwright install chromium
```

## Run

```bash
npm run worker -- enqueue --source google --area Ηλιούπολη --name "Ο Υμηττός" --url https://...
npm run worker -- drain     # drains scrape_jobs one at a time, human-paced, until empty
```

Ctrl+C finishes the current job, closes the browser and the database, then exits; a second Ctrl+C closes the browser and quits at once.

Enqueueing the same `--source`/`--url` (with the same name and area) twice while the first job is still
pending is a no-op: it prints the existing row id.

Local SQLite lives at `<repo>/data/restoria-ingest.sqlite` (+ `-wal`/`-shm` sidecars) and browser
profiles under `<repo>/.profiles/<source>/` — both anchored to the repo root whatever the current
folder, and both gitignored (`data/`, `*.sqlite*`, `.profiles/`). On Windows Pro/Enterprise the profile
dir is NTFS-EFS-encrypted automatically. On Windows **Home** (this PC) EFS does not exist: the worker prints a
clear warning (once per source) and carries on, relying on Chromium's own cookie encryption and on BitLocker
device encryption if it is on. Set `RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE=1` in the shell to make it refuse
to launch a browser without EFS (see `core/browser.ts`).

## Local data & personal data

| Where | What | Personal data? |
|---|---|---|
| `data/restoria-ingest.sqlite` (+`-wal`/`-shm`) → `businesses` | name, phone, email, address, lat/lng, website verdict | yes for the doctor vertical (natural persons) |
| … → `business_sources` (`raw_json`, `url`, `followers`) | per-source parsed payload (JSON-LD blocks, follower counts, parsed fields such as the vrisko phone) — never full page text | yes (same fields) |
| … → `business_media`, `data/media/<businessId>/` (once the image pipeline is wired) | downloaded public photos | possibly (doctor portraits) |
| … → `catalog_items` | menu / service names, prices, photos | no |
| `.profiles/<source>/` | Chromium profile of the throwaway account (cookies, local storage) | no client data |

Retention: there is no purge command yet. Rows stay until the operator deletes them (delete the SQLite file to
forget everything, or remove one `businesses` row — its sources, media and catalog rows go with it). How long
to keep them is the operator's decision (todo h31-10). The tool is local-only; nothing is uploaded anywhere.

## Test

```bash
npm test        # node:test via tsx — no live network, but adapter extractor
                 # tests do launch a real headless Chromium against fixture HTML
                 # (page.setContent, no navigation) for parity with production
npm run typecheck
```
