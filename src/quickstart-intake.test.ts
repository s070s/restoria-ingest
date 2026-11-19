import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openDatabase } from "./db/index.js";
import { getBusinessById, insertBusinessMedia, upsertBusiness, upsertBusinessSource, upsertCatalogItem } from "./db/queries.js";
import { runRestoriaReader } from "./restoria-reader.testkit.js";
import { buildQuickstartIntake, intakeCommand, QUICKSTART_MAX_LENGTH } from "./worker.js";

/** Handles stay referenced until exit: freeing a better-sqlite3 handle mid-run can crash Node 24 (see worker.test.ts). */
const keptAlive: unknown[] = [];

function withTempDb(run: (db: ReturnType<typeof openDatabase>, dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-quickstart-"));
  const db = openDatabase(path.join(dir, "test.sqlite"));
  keptAlive.push(db);
  try {
    run(db, dir);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** An invented doctor with everything the database can hold. */
function addFullDoctor(db: ReturnType<typeof openDatabase>): number {
  const id = upsertBusiness(db, {
    vertical: "doctor",
    placeId: null,
    name: "Δρ. Νίκος Αντωνίου",
    nameNorm: "δρ. νικος αντωνιου",
    area: "Κέντρο",
    city: "Βόλος",
    phone: "Τηλ.: 2421 555 110, Κιν. 6944 555 110",
    email: "info@antoniou-iatros.example.gr",
    address: "Δημητριάδος 78, Βόλος 383 33",
    lat: 39.369,
    lng: 22.944,
    websiteVerdict: "NONE",
  });
  upsertBusinessSource(db, { businessId: id, source: "vrisko", url: "https://www.vrisko.example/antoniou" });
  upsertBusinessSource(db, { businessId: id, source: "google", url: "https://www.google.example/p", rawJson: { googleMapsUrl: "https://maps.example/p" } });
  upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "a", name: "Εξέταση", nameEn: "Examination", description: "Πλήρης εξέταση", price: 40, duration: 30, source: "vrisko" });
  upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "b", name: "Συμβουλή", source: "vrisko" });
  insertBusinessMedia(db, { businessId: id, source: "vrisko", kind: "photo", filePath: path.join("data", "media", "1", "a.jpg") });
  insertBusinessMedia(db, { businessId: id, source: "vrisko", kind: "photo", filePath: path.join("data", "media", "1", "b.png") });
  insertBusinessMedia(db, { businessId: id, source: "vrisko", kind: "photo", filePath: path.join("data", "media", "1", "c.gif") });
  return id;
}

test("a stored business gives a quick-start file that Restoria's reader takes back with no refusal and no warning", () => {
  withTempDb((db) => {
    const id = addFullDoctor(db);
    const business = getBusinessById(db, id)!;
    const { file, photoNames } = buildQuickstartIntake(db, business, { specialty: "Ουρολόγος", now: "2026-11-19T10:00:00.000Z" });
    const [outcome] = runRestoriaReader([{ name: "intake.json", text: JSON.stringify(file), photoNames }]).results;
    assert.equal(outcome.refused, false, JSON.stringify(outcome.problems));
    assert.deepEqual(outcome.problems, []);
    assert.equal(outcome.values["doctor.specialty"], "Urologic");
    assert.deepEqual(outcome.values["doctor.name"], { el: "Δρ. Νίκος Αντωνίου", en: "" });
    assert.equal(outcome.values["contact.phone"], "2421 555 110");
    assert.equal(outcome.values["contact.email"], "info@antoniou-iatros.example.gr");
    assert.equal(outcome.values["contact.lat"], "39.369");
    assert.equal(outcome.values["links.vrisko"], "https://www.vrisko.example/antoniou");
    assert.equal(outcome.values["links.googleMaps"], "https://maps.example/p");
    assert.deepEqual(outcome.values["services.1.name"], { el: "Εξέταση", en: "Examination" });
    assert.equal(outcome.values["services.1.duration"], "30 λεπτά");
    assert.deepEqual(photoNames, ["a.jpg", "b.png"], "the GIF is not a picture the quick-start file takes");
    assert.equal(outcome.values["gallery.2.photo"], "b.png");
  });
});

test("the demo note, the prices and the sources go into _instructions, which the editor never reads back", () => {
  withTempDb((db) => {
    const business = getBusinessById(db, addFullDoctor(db))!;
    const { file } = buildQuickstartIntake(db, business, { specialty: "Ουρολόγος" });
    const text = (file._instructions as string[]).join("\n");
    assert.match(text, /restoria-ingest/);
    assert.match(text, /Εξέταση: 40/);
    assert.match(text, /Άλλα τηλέφωνα: 6944 555 110/);
    assert.match(text, /https:\/\/www\.vrisko\.example\/antoniou/);
    assert.equal(JSON.stringify(file.values).includes("restoria-ingest"), false);
  });
});

test("without --specialty the file says what is missing (the database does not hold the specialty) and the reader refuses it", () => {
  withTempDb((db) => {
    const business = getBusinessById(db, addFullDoctor(db))!;
    const { file, missing } = buildQuickstartIntake(db, business);
    assert.ok(missing.some((line) => line.startsWith("doctor.specialty")));
    const [outcome] = runRestoriaReader([{ name: "intake.json", text: JSON.stringify(file) }]).results;
    assert.equal(outcome.refused, true);
    assert.ok(outcome.problems.some((problem) => problem.code === "required_missing" && problem.key === "doctor.specialty"));
  });
});

test("the smallest business (a name, an area and a city) still reads back with a specialty given", () => {
  withTempDb((db) => {
    const id = upsertBusiness(db, { vertical: "doctor", placeId: null, name: "Δρ. Ελπίδα Βασιλείου", nameNorm: "δρ. ελπιδα βασιλειου", area: "Κέντρο", city: "Λάρισα", phone: null, address: null, lat: null, lng: null, websiteVerdict: null });
    const { file, missing } = buildQuickstartIntake(db, getBusinessById(db, id)!, { specialty: "Παιδίατρος" });
    assert.ok(missing.some((line) => line.startsWith("contact.phone")));
    assert.ok(missing.some((line) => line.startsWith("contact.street")));
    const [outcome] = runRestoriaReader([{ name: "intake.json", text: JSON.stringify(file) }]).results;
    assert.equal(outcome.refused, false, JSON.stringify(outcome.problems));
  });
});

test("an unreadable phone, a refused e-mail and a nameless service are left out and named in the warnings", () => {
  withTempDb((db) => {
    const id = upsertBusiness(db, { vertical: "doctor", placeId: null, name: "Δρ. Τεστ", nameNorm: "δρ. τεστ", area: "Κέντρο", city: "Βόλος", phone: "καλέστε μας", address: "Οδός 1", lat: null, lng: null, websiteVerdict: null });
    db.prepare("UPDATE businesses SET email = ? WHERE id = ?").run("info@x.gr, b@y.gr", id);
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "a", name: "Εξέταση", source: "vrisko" });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "b", name: "  ", source: "vrisko" });
    const { file, missing } = buildQuickstartIntake(db, getBusinessById(db, id)!, { specialty: "Ουρολόγος" });
    const values = file.values as Record<string, unknown>;
    assert.equal("contact.phone" in values, false);
    assert.equal("contact.email" in values, false);
    assert.equal("services.2.name" in values, false);
    assert.ok(missing.some((line) => line.includes("καλέστε μας")));
    assert.ok(missing.some((line) => line.includes("info@x.gr, b@y.gr")));
    assert.ok(missing.some((line) => line.includes("without a name")));
  });
});

test("a 301-character description moves into the service's body, a 121-character service name leaves that service out with a warning, and Restoria still takes the file", () => {
  withTempDb((db) => {
    const id = addFullDoctor(db);
    const longDescription = "Π".repeat(301);
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "long-description", name: "Μακρά περιγραφή", description: longDescription, source: "vrisko" });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "long-name", name: "Ν".repeat(121), description: "Σύντομη", source: "vrisko" });
    const { file, missing, photoNames } = buildQuickstartIntake(db, getBusinessById(db, id)!, { specialty: "Ουρολόγος" });
    const values = file.values as Record<string, unknown>;
    // The services are numbered in the order the database lists them: find the one that holds the long text.
    const bodyKey = Object.keys(values).find((key) => /^services\.\d+\.body$/.test(key));
    assert.ok(bodyKey, "the long description is in a body");
    assert.deepEqual(values[bodyKey], { el: longDescription, en: "" });
    assert.equal(bodyKey.replace(".body", ".description") in values, false);
    assert.equal(JSON.stringify(values).includes("Ν".repeat(121)), false, "the 121-character name is left out");
    assert.equal(Object.keys(values).filter((key) => key.endsWith(".name") && key.startsWith("services.")).length, 3, "the two other services and the long-description one stay");
    assert.ok(missing.some((line) => line.includes("services") && line.includes("120")), JSON.stringify(missing));
    const [outcome] = runRestoriaReader([{ name: "intake.json", text: JSON.stringify(file), photoNames }]).results;
    assert.equal(outcome.refused, false, JSON.stringify(outcome.problems));
    assert.deepEqual(outcome.problems, []);
    assert.deepEqual(outcome.values[bodyKey], { el: longDescription, en: "" });
  });
});

test("an over-long address, area, city or description (over the body's limit too) is left out with a warning, and Restoria takes the rest", () => {
  withTempDb((db) => {
    const id = upsertBusiness(db, {
      vertical: "doctor",
      placeId: null,
      name: "Δρ. Τεστ",
      nameNorm: "δρ. τεστ",
      area: "Α".repeat(81),
      city: "Β".repeat(81),
      phone: "2421 555 110",
      address: "Γ".repeat(121),
      lat: null,
      lng: null,
      websiteVerdict: null,
    });
    upsertCatalogItem(db, { businessId: id, vertical: "doctor", slug: "huge", name: "Εξέταση", description: "Δ".repeat(QUICKSTART_MAX_LENGTH["services.*.body"] + 1), source: "vrisko" });
    const { file, missing } = buildQuickstartIntake(db, getBusinessById(db, id)!, { specialty: "Ουρολόγος" });
    const values = file.values as Record<string, unknown>;
    for (const key of ["contact.street", "contact.area", "contact.city", "services.1.description", "services.1.body"]) assert.equal(key in values, false, `${key} is left out`);
    for (const key of ["contact.street", "contact.area", "contact.city", "services.1.description"]) assert.ok(missing.some((line) => line.startsWith(key)), `a warning names ${key}`);
    const [outcome] = runRestoriaReader([{ name: "intake.json", text: JSON.stringify(file) }]).results;
    assert.equal(outcome.refused, false, JSON.stringify(outcome.problems));
  });
});

test("a 121-character doctor name is left out with a warning (it is the one required text: Restoria then asks for it)", () => {
  withTempDb((db) => {
    const id = upsertBusiness(db, { vertical: "doctor", placeId: null, name: "Ι".repeat(121), nameNorm: "ι", area: "Κέντρο", city: "Βόλος", phone: null, address: null, lat: null, lng: null, websiteVerdict: null });
    const { file, missing } = buildQuickstartIntake(db, getBusinessById(db, id)!, { specialty: "Ουρολόγος" });
    assert.equal("doctor.name" in (file.values as Record<string, unknown>), false);
    assert.ok(missing.some((line) => line.startsWith("doctor.name") && line.includes("120")), JSON.stringify(missing));
  });
});

test("the length limits written in worker.ts are the catalogue's maxLength of the same keys", () => {
  const { catalogue } = runRestoriaReader([], true);
  assert.ok(catalogue);
  const limits = new Map(catalogue.fields.map((field) => [field.key, field.maxLength]));
  for (const [key, limit] of Object.entries(QUICKSTART_MAX_LENGTH)) {
    assert.equal(limits.get(key), limit, key);
  }
});

test("every key the file writes is a key of Restoria's catalogue, and kind and version are Restoria's", () => {
  withTempDb((db) => {
    const business = getBusinessById(db, addFullDoctor(db))!;
    const { file } = buildQuickstartIntake(db, business, { specialty: "Ουρολόγος" });
    const { catalogue } = runRestoriaReader([], true);
    assert.ok(catalogue);
    assert.equal(file.kind, catalogue.kind);
    assert.equal(file.templateVersion, catalogue.templateVersion);
    const known = new Set(catalogue.fields.map((field) => field.key));
    for (const key of Object.keys(file.values as Record<string, unknown>)) {
      assert.ok(known.has(key.replace(/\.\d+(?=\.|$)/g, ".*")), `${key} is no key of the quick-start catalogue`);
    }
  });
});

test("intake (no flag) writes the quick-start file, --legacy the old intake JSON; both refuse to overwrite", () => {
  withTempDb((db, dir) => {
    const id = addFullDoctor(db);
    const quick = intakeCommand(db, ["--id", String(id), "--specialty", "Ουρολόγος", "--out", path.join(dir, "q.json")], dir);
    assert.equal(quick.ok, true);
    // The only warning is the GIF the quick-start file cannot take.
    assert.deepEqual(quick.lines.filter((line) => line.startsWith("WARNING")).length, 1);
    assert.ok(quick.lines.some((line) => line.startsWith("WARNING") && line.includes("photos")));
    assert.equal(JSON.parse(readFileSync(path.join(dir, "q.json"), "utf8")).kind, "restoria-quickstart");
    const old = intakeCommand(db, ["--id", String(id), "--legacy", "--out", path.join(dir, "o.json")], dir);
    assert.equal(old.ok, true);
    assert.equal(JSON.parse(readFileSync(path.join(dir, "o.json"), "utf8")).vertical, "doctor");
    assert.match(intakeCommand(db, ["--id", String(id), "--out", path.join(dir, "q.json")], dir).lines[0], /already exists/);
    const bare = intakeCommand(db, ["--id", String(id), "--out", path.join(dir, "n.json")], dir);
    assert.ok(bare.lines.some((line) => line.startsWith("WARNING") && line.includes("doctor.specialty")));
    assert.equal(intakeCommand(db, ["--id", String(id), "--specialty"], dir).ok, false);
  });
});
