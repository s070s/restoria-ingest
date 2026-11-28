# restoria-ingest

Last checked: 2026-11-19

**Reference for developers** (what the tool is, setup, settings, data tables, retention, tests). To use the tool day
to day, follow [MANUAL.md](MANUAL.md): find doctors with no website, make a demo site, monthly purge, erasure
requests, and a practice section.

A **local-only** discovery/ingestion tool that scrapes public listing sources (Google, Instagram, Facebook, TikTok,
DoctorAnytime, Χρυσός Οδηγός, Vrisko) to feed seed content for Restoria's site builder. Never deployed, never public,
no cloud runtime, no CRM. The spec lives in the Owner's local planning pack, which is not in this repo.

Restoria's editor makes **doctor sites only**, so `doctor` is the only vertical here. The `vertical` field stays so
clinic and pharmacy can be added later. Node 24 (as Restoria).

## Shape

```
src/
  adapters/            # one per source, same interface; google.ts also has scrapeReviews(target): rating + reviews,
                       #   from a hand-made capture first (no browser), a guarded live visit only without one
  core/
    SourceAdapter.ts   # discover(area,vertical) / scrape(target) / detectWebsite(target)
    canonical.ts       # CanonicalBusiness (+ vertical-tagged catalog + content.json mapping)
    browser.ts         # Playwright sessions, pacing, backoff, circuit-breaker
    dedupe.ts          # idempotency keys, upsert
    images.ts          # download + normalize (template sharp sizes)
    detect-website.ts  # NONE/MAYBE/HAS website-verdict heuristic
  db/                  # local SQLite schema + queries; purge.ts = retention (see "Retention" below)
  worker.ts            # CLI: enqueue / drain (scrape_jobs one at a time, sleeping) / purge / mark-client /
                       #      prospects / intake
```

## Principles

Slow, human, invisible: a real browser, one target at a time, randomized delays, throwaway accounts, never parallel.
Every adapter navigates through `gotoGuarded` (`core/browser.ts`): a 429, a CAPTCHA page or an "unusual traffic" page
pauses that source for 6 h (its circuit breaker); waiting never uses up a job's retries. A job that fails 5 times
(`MAX_ATTEMPTS` in `worker.ts`) is marked failed and never retried automatically. This tool is not a critical-path
dependency for provisioning a site: Restoria's own intake form is the real content source; a scrape is optional seed
data.

## Setup

```bash
npm install
npx playwright install chromium
```

## Commands

Run from the `restoria-ingest` folder. Steps, sample output and what to do when it fails are in the
[manual](MANUAL.md).

| Command | What it does |
|---|---|
| `npm run worker -- enqueue --source <name> --area <area> --name "<business>" --url <profileUrl> [--vertical doctor]` | Queue one profile. The same `--source`/`--url` (with the same name and area) while the first job is pending is a no-op that prints the existing row id. `--vertical` defaults to `doctor`. |
| `npm run worker -- drain` | Fetch queued profiles one at a time, human-paced, until empty. Goes to the internet. Ctrl+C finishes the current job, closes the browser and the database, then exits; a second Ctrl+C quits at once. |
| `npm run worker -- prospects [--area <area>] [--verdict NONE\|MAYBE\|ALL] [--csv <file>]` | Table (+ Excel-ready CSV) of doctors that are not clients. No `--area` = all areas. `NONE` (default) = no website, `MAYBE`, `ALL` = NONE + MAYBE + rows never checked. The CSV is UTF-8 with a BOM, formula-looking text gets a leading `'`, and an existing file is never overwritten. |
| `npm run worker -- intake --id <id> [--specialty <name>] [--out <file>] [--legacy]` | Writes the demo-site file as Restoria's quick-start file, for «Νέος πελάτης…» → «Εισαγωγή αρχείου…» (default `<data>/intake/<id>-<name>.json`). `--specialty` is the one required fact the database lacks. `--legacy` writes the old intake JSON, which New site («Νέος ιστότοπος…») → From a file («Από αρχείο…») reads. Never overwrites. |
| `npm run worker -- mark-client (--id <id> \| --name "<name>") [--undo]` | Marks a business as a client (never purged). |
| `npm run purge [-- --dry-run]` | Retention purge (below). |
| `npm run purge -- --business-id <id> [--dry-run] [--include-client]` | Erase one business now. |

`prospects` and `intake` read only the local database (no network). A value flag without its value (`--csv` at the
end) is an error. `intake` works for any stored business (it says whether it is a client or a prospect) and warns about
each fact the file needs and the database lacks. The quick-start file (`buildQuickstartIntake` in `src/worker.ts`; the
test `src/quickstart-intake.test.ts` reads it back with Restoria's own reader and checks every key against Restoria's
field catalogue) holds the name, the phone and e-mail Restoria accepts (`src/core/restoria-formats.ts` mirrors Restoria's
`isPhoneNumber` and `EMAIL_PATTERN`: a label is dropped, the first of several numbers is used), the scraped address as
the street, area, city, the map point, the directory links, the services with their texts and duration, and the photo
names (JPG, PNG, WebP). Restoria refuses a whole file when one text is longer than its catalogue's limit, so a service
description over 300 characters is written as the service's full text (`services.N.body`), and any other over-long
value (a name, address, area, city, or a text over the full text's 6000) is left out with a WARNING line. What the format has no field for (prices, the demo note, the source links, the other phone
numbers) goes to `_instructions`, which the editor never reads. The site is always made hidden from search engines. The
test needs the Restoria checkout next to this folder (`RESTORIA_DIR` names another one). Restoria makes the site with
«Νέος πελάτης…» → «Εισαγωγή αρχείου…» (Restoria `docs/owner/EDITOR-GUIDE.md`).

## Settings

| Setting | Default | Effect |
|---|---|---|
| `RESTORIA_INGEST_DATA_DIR` | `<repo>/data` | Environment variable. Moves the database, the downloaded photos (`media/`) and the demo files (`intake/`) under the folder it names (created if missing). Used for practice and tests; see the manual's Practice section. A relative path is taken from the current folder. Empty = not set. Browser profiles stay in `<repo>/.profiles/`. |
| `RESTORIA_INGEST_REQUIRE_ENCRYPTED_PROFILE` | off | Set to `1` to refuse to launch a browser unless the profile folder is EFS-encrypted or its drive is encrypted (`core/browser.ts`). |

## Where the data lives

Local SQLite at `<data>/restoria-ingest.sqlite` (+ `-wal`/`-shm` sidecars) and browser profiles under
`<repo>/.profiles/<source>/`, where `<data>` is `<repo>/data` unless `RESTORIA_INGEST_DATA_DIR` says otherwise. The
defaults are anchored to the repo root whatever the current folder, and gitignored (`data/`, `*.sqlite*`,
`.profiles/`). None of it is in Restoria's backup, because it can be fetched again.

On Windows Pro/Enterprise the profile folder is NTFS-EFS-encrypted automatically. On Windows **Home** EFS does not
exist, so the tool asks Windows whether the drive holding the profile folder is encrypted as a whole (BitLocker /
"Device encryption", read without admin rights). If it is, nothing is printed. If the drive is not encrypted, or
Windows cannot say, the worker prints a warning (once per source) and carries on, relying on Chromium's own cookie
encryption.

## Local data & personal data

| Where | What | Personal data? |
|---|---|---|
| `data/restoria-ingest.sqlite` (+`-wal`/`-shm`) → `businesses` | name, phone, email, address, lat/lng, website verdict | yes for the doctor vertical (natural persons) |
| … → `business_sources` (`raw_json`, `url`, `followers`) | per-source parsed payload (JSON-LD blocks, follower counts, parsed fields such as the vrisko phone) — never full page text | yes (same fields) |
| … → `business_media`, `data/media/<businessId>/` (once the image pipeline is wired) | downloaded public photos | possibly (doctor portraits) |
| … → `catalog_items` | menu / service names, prices, photos | no |
| `data/intake/` | demo-site files written by `intake` | yes (same fields) |
| `.profiles/<source>/` | Chromium profile of the throwaway account (cookies, local storage) | no client data |

### Retention (how long data is kept)

These periods are the Owner's decision and are **pending a lawyer's check**. Change the two constants in
`src/db/purge.ts` if the lawyer says otherwise.

| Data | Kept for | Constant |
|---|---|---|
| A **prospect** (a business that is not marked as a client) with everything under it: sources, media, catalog rows and its image files in `data/media/<businessId>/` | 12 months after its last scrape (365 days) | `PROSPECT_RETENTION_DAYS` |
| **Raw page extras**: the `business_sources.raw_json` column (the parsed scrape payload), for everyone, clients too | 90 days after that source's scrape | `RAW_EXTRAS_RETENTION_DAYS` |

What "raw extras" means: nothing that builds a site reads `raw_json`. A site needs only `businesses` (name, phone,
email, address, coordinates, website verdict), `business_sources.url / handle / followers`, the media and catalog rows
and the image files. Those stay; only `raw_json` is emptied.

Clients are never purged. A business is a client only when you mark it with `mark-client` (everything starts as a
prospect). The editor's own list, Clients («Πελάτες») in Restoria, has its own button Clean up… («Εκκαθάριση…») (prospects 12 months after
their last activity); it reminds you to run this purge too, because the two tools keep separate copies. See also
`docs/developer/RUNBOOK.md` §2f in the `Restoria` repo.

The monthly routine (suggested: the same day as Restoria's monthly backup) and the erasure steps are in the
[manual](MANUAL.md#once-a-month-forget-old-data). The database changes of a purge are one transaction (all or
nothing). Image files are removed afterwards, and only inside the media folder (`<data>/media/`); a file stored
anywhere else is listed as "could not remove" and left alone.

## Test

```bash
npm run test:unit   # about 6 s, no browser: core, db, worker and the adapters that need none
npm test            # everything, about 13 s; boots ONE headless Chromium shared by all files
npm run typecheck
```

No live network in any of them. The adapter extractor tests launch a real headless Chromium against fixture HTML
(`page.setContent`, no navigation) for parity with production. `npm test` runs every test file in one process
(`--test-isolation=none`), so that Chromium starts once instead of once per file. `test:unit` lists its files by hand:
add a new test file that needs no browser to that list in `package.json`.
