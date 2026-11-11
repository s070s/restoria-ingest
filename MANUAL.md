# restoria-ingest — manual

Last checked: 2026-10-30

For the **Owner** (or a colleague) who uses the tool. This page is the everyday "how do I…". The
[README](README.md) is the reference (setup details, data tables, how long data is kept, tests).

## What it is for

It finds **doctors who have no website** and collects a doctor's public facts for a **demo site** you can show them.

1. It reads a doctor's public profile (Google, DoctorAnytime, Χρυσός Οδηγός, Vrisko; Instagram, Facebook and TikTok
   only add follower counts and links) and keeps what it found in a database on this PC.
2. `prospects` lists the doctors in an area with no website: your list of people to pitch.
3. `intake` writes a file for one of them. Restoria's Clients («Πελάτες») → Form import («Εισαγωγή φόρμας») checks it and keeps it as a
   record; you build the demo site from that record.

It runs only on this PC: never deployed, nothing public, no cloud. It is optional: a real client's content comes
from the intake form, not from here. It never contacts a doctor.

## How to type the commands

Every command below is typed in a **PowerShell window opened in the `restoria-ingest` folder** (it sits next to the
`Restoria` folder in the workspace). To open one: open the folder in File Explorer, click the address bar, type
`powershell` and press Enter. Press Enter after each command and wait until the prompt (`PS …>`) comes back; each
command takes a few seconds to start.

Commands write their result as plain lines. The "You should now see" lines show the shape; names and numbers will
differ.

To try everything **without touching real data**, read [Practice](#practice) first.

## Before the first real run (only you can do these)

**Quick checklist**
- [ ] A lawyer confirmed the legal check
- [ ] Throwaway accounts exist for the sources that need a login
- [ ] `npm install` and `npx playwright install chromium` were run once on this PC
- [ ] Device encryption is on for the drive (recommended)

1. **Legal check.** Collecting public listings of doctors (natural persons) is personal data. Have a lawyer confirm
   the purpose, the retention periods (README «Retention») and what you may store. Until then, do not fetch real
   profiles.
2. **Throwaway accounts.** Sources that need a login get their own spare account, never your personal one. Each
   source keeps its browser profile in `.profiles/<source>/`.
3. **Setup, once per PC.** In the PowerShell window described above, run:
   ```bash
   npm install
   npx playwright install chromium
   ```
   You should now see: both commands end without a red error line.
4. **Encrypted drive (recommended).** On Windows Home turn on "Device encryption" for the drive. Without it, the tool
   prints a warning once per source and carries on.

> **If it goes wrong:** `npm` is not recognised → Node is not installed on this PC; ask a developer (see the
> developer guide in the Restoria repo). A red error during `npx playwright install chromium` → check the internet
> connection and run it again.

## Everyday use

### 1. Add the profiles to fetch

One command per profile you found by hand (the address of the doctor's page on that source):

1. Run (replace the name and the address; `--source` is one of `google`, `doctoranytime`, `xrysosOdigos`,
   `vrisko`, `instagram`, `facebook`, `tiktok`):
   ```bash
   npm run worker -- enqueue --source doctoranytime --area Ηλιούπολη --name "Dr Example" --url https://...
   ```
   You should now see: `enqueued scrape_jobs row 1 for "Dr Example" (doctoranytime)`.
2. Run the same command again.
   You should now see: `already queued as scrape_jobs row 1 …`. Adding the same profile twice does nothing.

> **If it goes wrong:** a line starting `usage: npm run worker -- enqueue …` → a part is missing; `--source`,
> `--area`, `--name` and `--url` are all needed. Keep the name in quotes.

### 2. Fetch them

```bash
npm run worker -- drain
```

You should now see: `draining scrape_jobs — Ctrl+C to stop`. A real browser opens and works through the list one
profile at a time, slowly and with pauses, like a person. Let it run; it stops by itself when the list is empty.
**Ctrl+C** once finishes the current profile and stops; twice stops at once.

**This goes to the real internet. Never run it while practising**, and never on made-up addresses.

> **If it goes wrong:** it looks idle → when a source shows a block, a CAPTCHA or "unusual traffic", the tool pauses
> that source for 6 hours by itself and waits. Never try to get around it. If it keeps happening, stop using that
> source for a few days. A profile that fails 5 times is marked failed and not retried: check the address and add it
> again.

### 3. List the doctors to pitch

1. Run (`--area` is optional; without it you get every area; type it exactly as in step 1):
   ```bash
   npm run worker -- prospects --area Ηλιούπολη
   ```
   You should now see a table, then a count:
   ```
   id  name             area       city       phone        verdict  sources  last seen
   1   Dr Example       Ηλιούπολη  Ηλιούπολη  210 1234567  NONE     2        2026-10-30
   1 prospect(s)
   ```
   `0 prospect(s)` (only the heading line) means nothing matches: the area is spelled differently, nothing was
   fetched yet, or the doctor is already marked as a client. The **id** in the first column is what you use below.
2. To also get a file Excel opens (Greek shows correctly), add a **new** file name:
   ```bash
   npm run worker -- prospects --area Ηλιούπολη --csv ilioupoli.csv
   ```
   You should now see the same table and a last line `wrote ilioupoli.csv`. The file is saved in the folder
   your PowerShell window is in.

> **If it goes wrong:** `… already exists — pick another name or delete it yourself; nothing was written` → use a
> new file name each time. `--area needs a value` → you typed a flag with nothing after it.

Choose which doctors with `--verdict`:

- `NONE` (the default): no website found.
- `MAYBE`: unclear: no website field was found, or what was found could not be read. Check by hand before you pitch.
- `ALL`: both, plus doctors never checked.

Doctors you marked as clients never appear.

### 4. Make a demo site for one doctor

**Quick checklist**
- [ ] Run `intake --id N`
- [ ] Read the WARNING lines; open the file and fix what they name
- [ ] Start the editor (`npm run editor` in the `Restoria` folder)
- [ ] Form import («Εισαγωγή φόρμας»): upload the file, give the Folder name («Όνομα φακέλου»), Import details («Εισαγωγή στοιχείων»)
- [ ] Check the record says Ready to build («Έτοιμο για κατασκευή»)
- [ ] In the record's row press Create demo from the entry («Δημιουργία demo από την εγγραφή»)
- [ ] Replace the example's doctor name, specialty, biography and mobile (and its hours if the record had none); keep the site hidden from search engines

**4a. In PowerShell (`restoria-ingest` folder)**

1. Find the doctor's **id** with `prospects` (step 3), then run (12 is the id):
   ```bash
   npm run worker -- intake --id 12
   ```
   You should now see:
   ```
   #12 Dr Example (Ηλιούπολη) is a prospect
   wrote C:\…\restoria-ingest\data\intake\12-dr-example.json
   WARNING: fill seed.contact.address.full (no address stored) before importing
   street and zip are left blank (the scraped address is in address.full); fix by hand if wanted
   ```
   The file name is the id and the doctor's name in lower case, letters and digits only (Greek is kept). Each
   WARNING names one fact the database did not have.
2. For every WARNING, open the file in Notepad, find the word it names (for example `"phone"`), type the value
   between the quotes and save. What goes in is explained in "What goes into the file" below.

> **If it goes wrong:** `no business with id 12` → the id is wrong; read it again from `prospects`. `… already
> exists — pick another name or delete it yourself; nothing was written` → delete the old file, or add
> `--out other.json`.

**4b. In Restoria (the editor)**

3. Start the editor: in PowerShell in the `Restoria` folder run `npm run editor`, then open
   `http://127.0.0.1:3200/restoria` in the browser.
   You should now see the Restoria editor.
4. Click More («Περισσότερα») (⋯) → Clients («Πελάτες») → Form import («Εισαγωγή φόρμας»). Upload the file (or paste its text). Type the
   Folder name («Όνομα φακέλου») the demo site will have (for example `dr-example`) and press Import details («Εισαγωγή στοιχείων»).
   You should now see: the record in the list on that page, showing Ready to build («Έτοιμο για κατασκευή») when every fact passed
   the check, or Details pending («Εκκρεμούν στοιχεία») with what is wrong.
5. Make the demo site: in Restoria Clients («Πελάτες») → Form import («Εισαγωγή φόρμας»), press Create demo from the entry («Δημιουργία demo από την εγγραφή») in the
   record's row. It makes the site from the record: the practice's name, phone, e-mail, address, map point, hours,
   services and directory links. The doctor's name, specialty, biography and photos stay the example's until you
   replace them (the banner lists them). It keeps the site hidden from search engines and never publishes it.
   Restoria's `docs/EDITOR-GUIDE.md`, section "Make a demo site from an intake record", describes the button and what
   to do if it refuses.
6. Before you show it, check what the new site took from the doctor example: the doctor's name, specialty and
   biography and the mobile number, and the opening hours when the record had none, are the example's until you
   change them; profile and social links the record did not have are removed. Keep the demo hidden from search engines; the file asks
   for that (`noindex`).

> **If it goes wrong:** Details pending («Εκκρεμούν στοιχεία») → read what it says is wrong (usually a phone or e-mail it cannot
> read), fix it in the file and import again with a new Folder name («Όνομα φακέλου»).

Show the demo to the doctor yourself. The tool never contacts anyone.

**What goes into the file** (reference)

- **Phone.** Only a number the editor accepts. A label (for example «Τηλ.:») is removed, and from several numbers
  the first is used. The others, and the phone exactly as found, are kept in the file's notes. When no number could
  be read, the tool prints a WARNING. Type the phone into the file (`"phone"`, for example `"210 1234567"`) before
  importing, or into the site afterwards.
- **E-mail.** Only a single valid address goes in. Anything else (for example two addresses in one field) is left out
  with a WARNING, and the text as found is kept in the notes.
- **Services.** A service without a name is left out with a WARNING; the editor refuses a nameless one.
- **Links.** Only links from the directories it read (DoctorAnytime, Χρυσός Οδηγός, Vrisko, Google Maps); the rest
  are empty.
- **Address.** The whole address goes in as found. Street and postcode stay empty; split them on the site if you want.
- **Not in the file at all:** the English name, opening hours and the doctor's own social pages.
- **Existing files.** The tool never overwrites a file.

### 5. When a doctor becomes a client

1. Run (12 is the id from `prospects`; or use `--name "Exact name"`):
   ```bash
   npm run worker -- mark-client --id 12
   ```
   You should now see: `#12 Dr Example (Ηλιούπολη) marked as a client (kept for ever)`. From now on it is never
   purged and no longer listed by `prospects`.
2. To undo it: `npm run worker -- mark-client --id 12 --undo`
   You should now see: `#12 Dr Example (Ηλιούπολη) marked as a prospect again`.

> **If it goes wrong:** `no business found` → check the id or the exact name. `several businesses have that name,
> pick one with --id:` → use one of the `--id` lines it lists.

## Once a month: forget old data

Prospects are forgotten 12 months after they were last seen; the raw page details of everyone are forgotten after
90 days (details: README «Retention»). Do it on the same day as Restoria's monthly backup (`npm run backup` in the
`Restoria` folder).

**Quick checklist**
- [ ] Run the dry run
- [ ] Read what it says would go
- [ ] Run the real purge
- [ ] Read the "deleted" lines

1. Run the dry run. It changes nothing:
   ```bash
   npm run purge -- --dry-run
   ```
   You should now see:
   ```
   dry run: nothing is deleted
   would delete 0 prospect(s) not scraped for 365 days (clients are never purged)
   would delete 0 image file(s) of those prospects
   would clear the raw page extras of 0 source row(s) older than 90 days
   ```
2. Read the numbers. If they look wrong (many more than you expect), stop and ask a developer.
3. Run it for real:
   ```bash
   npm run purge
   ```
   You should now see the same lines starting `deleted …` and `cleared …`.

> **If it goes wrong:** a deleted prospect cannot be brought back from this tool; it can only be fetched again.
> Always run the dry run first.

## When someone asks to be erased

**Quick checklist**
- [ ] Find the id
- [ ] Dry run for that id
- [ ] Real erase
- [ ] Remove the doctor from Restoria's Clients («Πελάτες») too

1. Find the id with `prospects` (step 3), then run the dry run (12 is the id):
   ```bash
   npm run purge -- --business-id 12 --dry-run
   ```
   You should now see: `dry run: nothing is deleted`, then `would delete #12 Dr Example (Ηλιούπολη) with its sources,
   media and catalog rows` and `would delete 0 image file(s)`.
2. If it is the right doctor, erase for real. **This cannot be undone.**
   ```bash
   npm run purge -- --business-id 12
   ```
   You should now see: `deleted #12 Dr Example (Ηλιούπολη) with its sources, media and catalog rows`.
3. Restoria keeps its own copy: remove that doctor from Restoria's Clients («Πελάτες») too.

> **If it goes wrong:** `#12 … not purged: it is a client; add --include-client to erase it anyway` → a client is
> refused on purpose; add `--include-client` only if the erasure request is real. `no business found with id 12` →
> wrong id, or already erased.

## Where things are

The database, the photos and the demo files are under the `data/` folder of this tool; the browser profiles are under
`.profiles/`. The full table is in the [README](README.md#local-data--personal-data). All of it stays on this PC: it
is never committed and not in Restoria's backup, because it can be fetched again. Do not copy it anywhere else.

## Practice

Practise with a **separate data folder**, so the real database, photos and demo files are never touched. Setting
`RESTORIA_INGEST_DATA_DIR` moves all three; it only lasts for the PowerShell window you set it in.

1. Open PowerShell in the `restoria-ingest` folder and run:
   ```powershell
   $env:RESTORIA_INGEST_DATA_DIR = "$env:TEMP\restoria-ingest-practice"
   ```
   You should now see: nothing; the prompt just comes back. Keep this window for all exercises. (A new window is
   back on the real data.)
2. **Never run `drain` while practising**, and use made-up addresses only (`https://example.invalid/...`). Nothing
   else in this manual goes to the internet.

**Exercise 1: add a profile twice.** Run step 1 with `--name "Dr Practice"` and `--url https://example.invalid/one`,
then the same command again — *Correct looks like:* the first prints `enqueued scrape_jobs row 1 for "Dr Practice"
(doctoranytime)`, the second `already queued as scrape_jobs row 1 …`.

**Exercise 2: an empty list and the CSV rule.** Run `npm run worker -- prospects --csv test.csv`, then the same
command again — *Correct looks like:* the first prints the heading line, `0 prospect(s)` and `wrote test.csv`
(the file is in your current folder; delete it afterwards); the second prints `test.csv already exists …
nothing was written`. (Practice rows only appear after a real fetch, so the list stays empty.)

**Exercise 3: the safety nets.** Run `npm run purge -- --dry-run`, then `npm run purge -- --business-id 1 --dry-run`,
then `npm run worker -- intake --id 1` — *Correct looks like:* the first shows `dry run: nothing is deleted` and
three "would …" lines with 0, the second `no business found with id 1`, the third `no business with id 1`.

When done, close the PowerShell window. To remove the practice data, delete the folder
`restoria-ingest-practice` inside `%TEMP%` yourself.
