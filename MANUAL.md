# restoria-ingest — manual

For the Owner (or a colleague) who uses the tool. The README is the technical reference (setup, data tables,
retention constants, tests); this page is the everyday "how do I…".

## What it is for

It finds **doctors who have no website** and collects a doctor's public facts for a **demo site** you can show them.

1. It reads a doctor's public profile (Google, DoctorAnytime, Χρυσός Οδηγός, Vrisko; Instagram, Facebook and TikTok
   only add follower counts and links) and keeps what it found in a database on this PC.
2. `prospects` lists the doctors in an area with no website: your list of people to pitch.
3. `intake` writes a file for one of them. Restoria's «Πελάτες» → «Εισαγωγή φόρμας» checks it and keeps it as a
   record; you build the demo site from that record.

It runs only on this PC: never deployed, nothing public, no cloud. It is optional: a real client's content comes
from the intake form, not from here.

## Before the first real run (only you can do these)

- **Legal check.** Collecting public listings of doctors (natural persons) is personal data. Have a lawyer confirm the
  purpose, the retention periods (README «Retention») and what you may store. Until then, do not fetch real profiles.
- **Throwaway accounts.** Sources that need a login get their own spare account, never your personal one. Each
  source keeps its browser profile in `.profiles/<source>/`.
- **Setup, once per PC:** in this folder run `npm install` and `npx playwright install chromium`.
- **Encrypted drive (recommended).** On Windows Home turn on "Device encryption" for the drive. Without it, the tool
  prints a warning once per source and carries on.

## Everyday use

### 1. Add the profiles to fetch

One command per profile you found by hand (the address of the doctor's page on that source):

```bash
npm run worker -- enqueue --source doctoranytime --area Ηλιούπολη --name "Dr Example" --url https://...
```

`--source` is one of `google`, `doctoranytime`, `xrysosOdigos`, `vrisko`, `instagram`, `facebook`, `tiktok`.
Adding the same profile twice does nothing; it shows the row already waiting.

### 2. Fetch them

```bash
npm run worker -- drain
```

It opens a real browser and works through the list one profile at a time, slowly and with pauses, like a person. Let
it run; it stops by itself when the list is empty. **Ctrl+C** once finishes the current profile and stops; twice stops
at once.

- **It looks idle.** When a source shows a block, a CAPTCHA or "unusual traffic", the tool pauses that source for 6 hours
  by itself and waits. Never try to get around it. If it keeps happening, stop using that source for a few days.
- **A profile that fails 5 times** is marked as failed and not retried. Check the address, and add it again if it
  was wrong.

### 3. List the doctors to pitch

```bash
npm run worker -- prospects --area Ηλιούπολη
npm run worker -- prospects --area Ηλιούπολη --csv ilioupoli.csv   # also a file Excel opens (Greek shows correctly)
```

It shows id, name, area, city, phone, website verdict, how many sources found them, and the date last seen. Doctors you
marked as clients never appear.

- `--verdict NONE` (the default): no website found.
- `--verdict MAYBE`: unclear: no website field was found, or what was found could not be read. Check by hand before
  you pitch.
- `--verdict ALL`: both, plus doctors never checked.

### 4. Make a demo site for one doctor

```bash
npm run worker -- intake --id 12
```

It writes `data/intake/12-<name>.json` and prints any warnings. Then, in Restoria:

1. «Πελάτες» → «Εισαγωγή φόρμας» → upload the file (or paste its text). Give the «Όνομα φακέλου» the demo site will
   have (for example `dr-example`) and press «Εισαγωγή στοιχείων».
2. The record appears on that page. It shows «Έτοιμο για κατασκευή» when every fact passed the check, or «Εκκρεμούν
   στοιχεία» with what is wrong.
3. Make the demo site by hand: dashboard → «Νέος ιστότοπος…» → «Νέος πελάτης…». Copy in the doctor's name, phone,
   address, directory links and services from the file. The import does not create the site for you.
4. Before you show it, check what the new site took from the doctor example: opening hours, mobile number and social
   links are the example's until you change or remove them. Keep the demo hidden from search engines; the file asks
   for that (`noindex`).

What goes into the file:

- **Phone.** Only a number the editor accepts. A label (for example «Τηλ.:») is removed, and from several numbers
  the first is used. The others, and the phone exactly as found, are kept in the file's notes. When no number could be
  read, the tool prints a WARNING. Type the phone into the file (`seed.contact.phone`, for example `"210 1234567"`)
  before importing, or into the site afterwards.
- **E-mail.** Only a single valid address goes in. Anything else (for example two addresses in one field) is left out
  with a WARNING, and the text as found is kept in the notes.
- **Services.** A service without a name is left out with a WARNING; the editor refuses a nameless one.
- **Links.** Only links from the directories it read (DoctorAnytime, Χρυσός Οδηγός, Vrisko, Google Maps); the rest are
  empty.
- **Address.** The whole address goes in as found. Street and postcode stay empty; split them on the site if you want.
- **Not in the file at all:** the English name, opening hours and the doctor's own social pages.
- **Existing files.** The tool never overwrites a file. Delete the old one, or choose another name with
  `--out other.json`.

Show the demo to the doctor yourself. The tool never contacts anyone.

### 5. When a doctor becomes a client

```bash
npm run worker -- mark-client --id 12          # never purged from now on
npm run worker -- mark-client --id 12 --undo   # back to a prospect
```

## Once a month: forget old data

Do it on the same day as Restoria's monthly backup. Prospects are forgotten 12 months after they were last seen; the
raw page details of everyone are forgotten after 90 days.

```bash
npm run purge -- --dry-run   # shows what would go, changes nothing
npm run purge                # does it
```

## When someone asks to be erased

```bash
npm run purge -- --business-id 12 --dry-run   # shows exactly what would go
npm run purge -- --business-id 12             # erases the doctor, the sources, the photos and the services
```

A client is refused unless you add `--include-client`. Also remove that doctor from Restoria's «Πελάτες», which keeps
its own copy.

## Where things are

| What | Where |
|---|---|
| The database | `data/restoria-ingest.sqlite` |
| Downloaded photos | `data/media/<id>/` |
| Demo files | `data/intake/` |
| Browser profiles of the throwaway accounts | `.profiles/<source>/` |

All of it stays on this PC: it is never committed and not in Restoria's backup, because it can be fetched again. Do
not copy it anywhere else.
