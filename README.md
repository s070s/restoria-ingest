# restoria-ingest

**Using the tool day to day:** [MANUAL.md](MANUAL.md) (find doctors with no website, make a demo site, monthly purge,
erasure requests). This README is the technical reference.

A **local-only** discovery/ingestion tool (plan 02 of the `Restoria` planning pack) that
scrapes public listing sources (Google, Instagram, Facebook, TikTok,
DoctorAnytime, Χρυσός Οδηγός, Vrisko) to feed template/seed content for Restoria's site
builder. Never deployed, never public, no cloud runtime, no CRM — see plan 02 §1/§7/§8 in
the sibling `Restoria` repo's (git-excluded, local-only) `plans/` folder for the full spec.

Restoria's editor makes **doctor sites only**, so `doctor` is the only vertical here. The `vertical` field stays so
clinic and pharmacy can be added later. Node 24 (as Restoria).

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
  db/                  # local SQLite schema + queries; purge.ts = retention (see "Retention" below)
  worker.ts            # CLI: enqueue / drain (scrape_jobs one at a time, sleeping) / purge / mark-client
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
npm run worker -- enqueue --source google --area Ηλιούπολη --name "Dr Example" --url https://... --vertical doctor
npm run worker -- drain     # drains scrape_jobs one at a time, human-paced, until empty
```

`--vertical` is `doctor` (the only kind Restoria builds now); left out, it means `doctor`.

Two more commands help find doctors with no website and pre-fill a sample site for them:

```bash
npm run worker -- prospects --area Ηλιούπολη --verdict NONE --csv list.csv   # table (+ Excel-ready CSV) of doctors to pitch
npm run worker -- intake --id 12      # writes data/intake/12-<name>.json for Restoria «Πελάτες» → «Εισαγωγή φόρμας»
```

`prospects` lists only prospects (never clients). `--verdict` is `NONE` (no website, the default), `MAYBE`, or `ALL`
(= NONE + MAYBE + rows never checked, whose verdict is empty). `--csv` is UTF-8 with a BOM so Excel shows Greek correctly.
`intake` works for any stored business (it says whether it is a client or a prospect), marks the site `noindex`,
and warns about each required fact the database lacks that you must fill in the file before importing; street and zip
are always left blank. Phone and e-mail go in only in a form Restoria's import accepts (`src/core/restoria-formats.ts`
mirrors Restoria's `isPhoneNumber` and `EMAIL_PATTERN`): a label is dropped, the first of several numbers is used, and
the stored text and the other numbers go to `notes`; nothing readable → empty value plus a WARNING. Nameless services
are left out. `presence` carries every doctor key (null when unknown), so no doctor-example link survives. Restoria
stores the import as a pipeline record; the site itself is still made with «Νέος πελάτης…». A value flag without its
value (`--csv` at the end) is an error. Neither command overwrites an existing file. Both read only the local
database (no network), so the legal check and the throwaway accounts are still needed before any real scraping.

Ctrl+C finishes the current job, closes the browser and the database, then exits; a second Ctrl+C closes the browser and quits at once.

Enqueueing the same `--source`/`--url` (with the same name and area) twice while the first job is still
pending is a no-op: it prints the existing row id.

Local SQLite lives at `<repo>/data/restoria-ingest.sqlite` (+ `-wal`/`-shm` sidecars) and browser
profiles under `<repo>/.profiles/<source>/` — both anchored to the repo root whatever the current
folder, and both gitignored (`data/`, `*.sqlite*`, `.profiles/`). On Windows Pro/Enterprise the profile
dir is NTFS-EFS-encrypted automatically. On Windows **Home** EFS does not exist, so the tool asks Windows whether
the drive holding the profile folder is encrypted as a whole (BitLocker / "Device encryption", read without admin
rights). If it is, nothing is printed. If the drive is not encrypted, or Windows cannot say, the worker prints a clear
warning (once per source) and carries on, relying on Chromium's own cookie encryption. Set
`RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE=1` in the shell to make it refuse to launch a browser unless the folder is
EFS-encrypted or its drive is encrypted (see `core/browser.ts`).

## Local data & personal data

| Where | What | Personal data? |
|---|---|---|
| `data/restoria-ingest.sqlite` (+`-wal`/`-shm`) → `businesses` | name, phone, email, address, lat/lng, website verdict | yes for the doctor vertical (natural persons) |
| … → `business_sources` (`raw_json`, `url`, `followers`) | per-source parsed payload (JSON-LD blocks, follower counts, parsed fields such as the vrisko phone) — never full page text | yes (same fields) |
| … → `business_media`, `data/media/<businessId>/` (once the image pipeline is wired) | downloaded public photos | possibly (doctor portraits) |
| … → `catalog_items` | menu / service names, prices, photos | no |
| `.profiles/<source>/` | Chromium profile of the throwaway account (cookies, local storage) | no client data |

### Retention (how long data is kept)

These periods are the Owner's decision (2026-10-10) and are **pending a lawyer's check**. Change the two
constants in `src/db/purge.ts` if the lawyer says otherwise.

| Data | Kept for | Constant |
|---|---|---|
| A **prospect** (a business that is not marked as a client) with everything under it: sources, media, catalog rows and its image files in `data/media/<businessId>/` | 12 months after its last scrape (365 days) | `PROSPECT_RETENTION_DAYS` |
| **Raw page extras**: the `business_sources.raw_json` column (the parsed scrape payload), for everyone, clients too | 90 days after that source's scrape | `RAW_EXTRAS_RETENTION_DAYS` |

What "raw extras" means: nothing that builds a site reads `raw_json`. A site needs only `businesses`
(name, phone, email, address, coordinates, website verdict), `business_sources.url / handle / followers`,
the media and catalog rows and the image files. Those stay; only `raw_json` is emptied.

Clients are never purged. A business is a client only when you mark it (everything starts as a prospect):

```bash
npm run worker -- mark-client --id 12              # or: --name "Exact business name"
npm run worker -- mark-client --id 12 --undo       # back to a prospect
```

The editor's own list, «Πελάτες» in Restoria, has its own button «Εκκαθάριση…» (prospects 12 months after their last
activity); it reminds you to run this purge too, because the two tools keep separate copies. This tool's data is not in
Restoria's `npm run backup` (it can be scraped again; `docs/RUNBOOK.md` §2f in the `Restoria` repo).

Run the purge (suggested: once a month, the same day as Restoria's monthly backup):

```bash
npm run purge -- --dry-run   # only lists what would go: counts and names, changes nothing
npm run purge                # does it, and prints what was deleted
```

The database changes are one transaction (all or nothing). Image files are removed afterwards, and only
inside `data/media/`; a file stored anywhere else is listed as "could not remove" and left alone.

Erase one business now, for example after an erasure request (works on a business scraped yesterday too):

```bash
npm run purge -- --business-id 12 --dry-run   # shows what would go: the row, its sources, media, catalog rows and image files
npm run purge -- --business-id 12             # does it
npm run purge -- --business-id 12 --include-client   # a client is refused unless you add this
```

## Test

```bash
npm run test:unit   # about 6 s, no browser: core, db, worker and the adapters that need none
npm test            # everything, about 13 s; boots ONE headless Chromium shared by all files
npm run typecheck
```

No live network in any of them. The adapter extractor tests launch a real headless Chromium against
fixture HTML (`page.setContent`, no navigation) for parity with production. `npm test` runs every test file
in one process (`--test-isolation=none`), so that Chromium starts once instead of once per file (it was about
40 s). `test:unit` lists its files by hand: add a new test file that needs no browser to that list in
`package.json`. Measured on 2026-10-10 on the Owner PC: `npm test` 40 s before, 13 s after;
`test:unit` 12-19 s before (the same files, one process per file), 6 s after.
