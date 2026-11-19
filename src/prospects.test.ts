import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openDatabase } from "./db/index.js";
import {
  insertBusinessMedia,
  setBusinessIsClient,
  upsertBusiness,
  upsertBusinessSource,
  upsertCatalogItem,
} from "./db/queries.js";
import { intakeCommand, prospectsCommand } from "./worker.js";

/** Handles stay referenced until exit: freeing a better-sqlite3 handle mid-run can crash Node 24 (see worker.test.ts). */
const keptAlive: unknown[] = [];

function withTempDb(run: (db: ReturnType<typeof openDatabase>, dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-prospects-"));
  const db = openDatabase(path.join(dir, "test.sqlite"));
  keptAlive.push(db);
  try {
    run(db, dir);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function addDoctor(
  db: ReturnType<typeof openDatabase>,
  name: string,
  overrides: { area?: string; verdict?: string | null; phone?: string | null; address?: string | null } = {},
): number {
  return upsertBusiness(db, {
    vertical: "doctor",
    placeId: null,
    name,
    nameNorm: name.toLowerCase(),
    area: overrides.area ?? "Ηλιούπολη",
    city: "Αθήνα",
    phone: "phone" in overrides ? overrides.phone : "210 1234567",
    address: "address" in overrides ? overrides.address : "Οδός 1",
    lat: 37.9,
    lng: 23.7,
    websiteVerdict: "verdict" in overrides ? overrides.verdict : "NONE",
  });
}

test("prospects: default lists NONE prospects only, never clients", () => {
  withTempDb((db) => {
    addDoctor(db, "Alpha", { verdict: "NONE" });
    addDoctor(db, "Beta", { verdict: "MAYBE" });
    addDoctor(db, "Gamma", { verdict: null });
    addDoctor(db, "Delta", { verdict: "HAS" });
    const clientId = addDoctor(db, "Client", { verdict: "NONE" });
    setBusinessIsClient(db, clientId, true);

    const text = prospectsCommand(db, []).lines.join("\n");
    assert.match(text, /Alpha/);
    assert.doesNotMatch(text, /Beta|Gamma|Delta|Client/);
  });
});

test("prospects: MAYBE and ALL filters; ALL adds never-checked rows but not HAS", () => {
  withTempDb((db) => {
    addDoctor(db, "Alpha", { verdict: "NONE" });
    addDoctor(db, "Beta", { verdict: "MAYBE" });
    addDoctor(db, "Gamma", { verdict: null });
    addDoctor(db, "Delta", { verdict: "HAS" });

    const maybe = prospectsCommand(db, ["--verdict", "maybe"]).lines.join("\n");
    assert.match(maybe, /Beta/);
    assert.doesNotMatch(maybe, /Alpha|Gamma/);

    const all = prospectsCommand(db, ["--verdict", "ALL"]).lines.join("\n");
    assert.match(all, /Alpha/);
    assert.match(all, /Beta/);
    assert.match(all, /Gamma/);
    assert.doesNotMatch(all, /Delta/);

    assert.equal(prospectsCommand(db, ["--verdict", "HAS"]).ok, false);
  });
});

test("prospects: --area filters", () => {
  withTempDb((db) => {
    addDoctor(db, "Alpha", { area: "Ηλιούπολη" });
    addDoctor(db, "Beta", { area: "Γλυφάδα" });
    const text = prospectsCommand(db, ["--area", "Γλυφάδα"]).lines.join("\n");
    assert.match(text, /Beta/);
    assert.doesNotMatch(text, /Alpha/);
  });
});

test("prospects: --csv writes a BOM, the columns and Greek text, and refuses to overwrite", () => {
  withTempDb((db, dir) => {
    const id = addDoctor(db, 'Γιατρός "Α"');
    upsertBusinessSource(db, { businessId: id, source: "vrisko", url: "https://vrisko.example/1" });
    const csvFile = path.join(dir, "list.csv");

    const first = prospectsCommand(db, ["--csv", csvFile]);
    assert.equal(first.ok, true);
    const bytes = readFileSync(csvFile);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const lines = bytes.toString("utf8").slice(1).split("\r\n");
    assert.equal(lines[0], "id,name,area,city,phone,verdict,sources,last seen");
    assert.match(lines[1], new RegExp(`^${id},"Γιατρός ""Α""",Ηλιούπολη,Αθήνα,210 1234567,NONE,1,\\d{4}-\\d{2}-\\d{2}$`));

    writeFileSync(csvFile, "keep me");
    const second = prospectsCommand(db, ["--csv", csvFile]);
    assert.equal(second.ok, false);
    assert.match(second.lines[0], /already exists/);
    assert.equal(readFileSync(csvFile, "utf8"), "keep me");
  });
});

test("prospects: --csv keeps formula-like scraped text as text, phones unchanged", () => {
  withTempDb((db, dir) => {
    addDoctor(db, "=HYPERLINK(1)", { phone: "+30 210 1234567" });
    const csvFile = path.join(dir, "list.csv");
    assert.equal(prospectsCommand(db, ["--csv", csvFile]).ok, true);
    const row = readFileSync(csvFile, "utf8").slice(1).split("\r\n")[1];
    assert.match(row, /^\d+,'=HYPERLINK\(1\),Ηλιούπολη,Αθήνα,\+30 210 1234567,/);
  });
});

test("prospects: --csv guards formulas that start with + or - and a digit", () => {
  withTempDb((db, dir) => {
    addDoctor(db, "-2+3+cmd|' /C calc'!A0", { area: "A" });
    addDoctor(db, '+1+HYPERLINK("http://x","y")', { area: "B" });
    const csvFile = path.join(dir, "list.csv");
    assert.equal(prospectsCommand(db, ["--csv", csvFile]).ok, true);
    const rows = readFileSync(csvFile, "utf8").slice(1).split("\r\n");
    assert.match(rows[1], /^\d+,'-2\+3\+cmd/);
    assert.match(rows[2], /^\d+,"'\+1\+HYPERLINK/);
  });
});

test("prospects and intake: a flag without its value is an error, not ignored", () => {
  withTempDb((db, dir) => {
    addDoctor(db, "Alpha");
    assert.deepEqual(prospectsCommand(db, ["--csv"]), { lines: ["--csv needs a value"], ok: false });
    assert.equal(prospectsCommand(db, ["--area", "--csv", "x.csv"]).ok, false);
    assert.equal(intakeCommand(db, ["--id", "1", "--out"], dir).ok, false);
  });
});

test("intake --legacy: maps the row to the old intake payload fields, noindex true", () => {
  withTempDb((db, dir) => {
    const id = addDoctor(db, "Dr Example");
    upsertBusinessSource(db, { businessId: id, source: "vrisko", url: "https://vrisko.example/1" });
    upsertBusinessSource(db, { businessId: id, source: "instagram", url: "https://instagram.example/x" });
    upsertBusinessSource(db, {
      businessId: id,
      source: "google",
      url: "https://google.example/p",
      rawJson: { googleMapsUrl: "https://maps.example/p" },
    });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "a", name: "Εξέταση", priceLabel: "40 €", description: "Περιγραφή", source: "vrisko" });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "b", name: "Συμβουλή", price: 30, source: "vrisko" });
    insertBusinessMedia(db, { businessId: id, source: "vrisko", kind: "photo", filePath: path.join("data", "media", "1", "a.jpg") });

    const outFile = path.join(dir, "out", "intake.json");
    const outcome = intakeCommand(db, ["--legacy", "--id", String(id), "--out", outFile], dir);
    assert.equal(outcome.ok, true);
    assert.match(outcome.lines[0], /prospect/);
    assert.equal(outcome.lines.some((line) => line.startsWith("WARNING")), false);

    const payload = JSON.parse(readFileSync(outFile, "utf8"));
    assert.equal(payload.vertical, "doctor");
    assert.deepEqual(payload.seed.identity, { name: { el: "Dr Example", en: "" }, domain: null });
    assert.equal(payload.seed.contact.phone, "210 1234567");
    assert.equal(payload.seed.contact.email, null);
    assert.deepEqual(payload.seed.contact.address, { street: "", zip: "", area: "Ηλιούπολη", city: "Αθήνα", full: "Οδός 1" });
    assert.deepEqual(payload.seed.contact.coords, { lat: 37.9, lng: 23.7 });
    // Every doctor key is sent (null when unknown), so no example placeholder link survives a merge.
    assert.deepEqual(payload.seed.presence, {
      google: null,
      googleMaps: "https://maps.example/p",
      doctoranytime: null,
      xrysosOdigos: null,
      vrisko: "https://vrisko.example/1",
    });
    assert.equal(payload.seed.noindex, true);
    assert.deepEqual(payload.items, [
      { name: "Εξέταση", price: "40 €", description: "Περιγραφή" },
      { name: "Συμβουλή", price: "30" },
    ]);
    assert.deepEqual(payload.photos, [{ filename: "a.jpg" }]);
    assert.ok(!Number.isNaN(Date.parse(payload.submittedAt)));
    assert.match(payload.notes, /restoria-ingest/);
    assert.match(payload.notes, /https:\/\/vrisko\.example\/1/);
  });
});

test("intake: warns about a missing phone and address, says client, refuses overwrite and unknown ids", () => {
  withTempDb((db, dir) => {
    const id = addDoctor(db, "No Phone", { phone: null, address: null });
    setBusinessIsClient(db, id, true);

    const outcome = intakeCommand(db, ["--legacy", "--id", String(id)], dir);
    assert.equal(outcome.ok, true);
    assert.match(outcome.lines[0], /a client/);
    assert.ok(outcome.lines.some((line) => line.startsWith("WARNING") && line.includes("seed.contact.phone")));
    assert.ok(outcome.lines.some((line) => line.startsWith("WARNING") && line.includes("address.full")));
    assert.ok(existsSync(path.join(dir, `${id}-no-phone.json`)));

    const again = intakeCommand(db, ["--legacy", "--id", String(id)], dir);
    assert.equal(again.ok, false);
    assert.match(again.lines[0], /already exists/);

    assert.equal(intakeCommand(db, ["--id", "999"], dir).ok, false);
    assert.equal(intakeCommand(db, [], dir).ok, false);
  });
});

test("intake: imports only a phone Restoria accepts; the rest goes to the notes", () => {
  withTempDb((db, dir) => {
    const labelled = addDoctor(db, "Labelled", { phone: "Τηλ.: 210 1234567, Κιν. 697 1234567" });
    const unreadable = addDoctor(db, "Unreadable", { phone: "καλέστε μας" });

    const first = intakeCommand(db, ["--legacy", "--id", String(labelled), "--out", path.join(dir, "a.json")], dir);
    assert.equal(first.lines.some((line) => line.startsWith("WARNING")), false);
    const payload = JSON.parse(readFileSync(path.join(dir, "a.json"), "utf8"));
    assert.equal(payload.seed.contact.phone, "210 1234567");
    assert.match(payload.notes, /Άλλα τηλέφωνα: 697 1234567/);
    assert.match(payload.notes, /Τηλ\.: 210 1234567, Κιν\. 697 1234567/);

    const second = intakeCommand(db, ["--legacy", "--id", String(unreadable), "--out", path.join(dir, "b.json")], dir);
    assert.ok(second.lines.some((line) => line.startsWith("WARNING") && line.includes("καλέστε μας")));
    assert.equal(JSON.parse(readFileSync(path.join(dir, "b.json"), "utf8")).seed.contact.phone, "");
  });
});

test("intake: an e-mail Restoria refuses and services without a name are left out, with a warning", () => {
  withTempDb((db, dir) => {
    const id = addDoctor(db, "Mail");
    db.prepare("UPDATE businesses SET email = ? WHERE id = ?").run("info@x.gr, b@y.gr", id);
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "a", name: "Εξέταση", source: "vrisko" });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "b", name: "  ", source: "vrisko" });

    const outcome = intakeCommand(db, ["--legacy", "--id", String(id), "--out", path.join(dir, "m.json")], dir);
    assert.ok(outcome.lines.some((line) => line.startsWith("WARNING") && line.includes("seed.contact.email")));
    assert.ok(outcome.lines.some((line) => line.startsWith("WARNING") && line.includes("without a name")));
    const payload = JSON.parse(readFileSync(path.join(dir, "m.json"), "utf8"));
    assert.equal(payload.seed.contact.email, null);
    assert.match(payload.notes, /info@x\.gr, b@y\.gr/);
    assert.deepEqual(payload.items, [{ name: "Εξέταση" }]);
  });
});
