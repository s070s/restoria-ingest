import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { markClientCommand, purgeCommand } from "../worker.js";
import { closeDatabase, openDatabase } from "./index.js";
import {
  PROSPECT_RETENTION_DAYS,
  RAW_EXTRAS_RETENTION_DAYS,
  applyPurgePlan,
  buildPurgePlan,
  runPurge,
} from "./purge.js";
import {
  insertBusinessMedia,
  getBusinessById,
  listBusinessMedia,
  listBusinessSources,
  listCatalogItems,
  setBusinessIsClient,
  upsertBusiness,
  upsertBusinessSource,
  upsertCatalogItem,
} from "./queries.js";

/** Same reason as in queries.test.ts: keep better-sqlite3 handles alive until the process exits. */
const keptAlive: unknown[] = [];

const NOW = new Date("2026-10-10T12:00:00.000Z");
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * MILLISECONDS_PER_DAY).toISOString();
}

interface TestWorld {
  db: ReturnType<typeof openDatabase>;
  mediaRoot: string;
}

function withTempWorld<T>(run: (world: TestWorld) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-purge-"));
  const db = openDatabase(path.join(dir, "test.sqlite"));
  keptAlive.push(db);
  try {
    return run({ db, mediaRoot: path.join(dir, "media") });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A business last seen `lastSeenDaysAgo` days ago, with one source scraped `scrapedDaysAgo` days ago. */
function addBusiness(
  world: TestWorld,
  name: string,
  lastSeenDaysAgo: number,
  scrapedDaysAgo: number,
): number {
  const businessId = upsertBusiness(
    world.db,
    { vertical: "doctor", placeId: null, name, nameNorm: name.toLowerCase(), area: "Athens", city: "Athens" },
    daysAgo(lastSeenDaysAgo),
  );
  upsertBusinessSource(world.db, {
    businessId,
    source: "vrisko",
    url: `https://example.test/${businessId}`,
    rawJson: { phone: "2100000000" },
    scrapedAt: daysAgo(scrapedDaysAgo),
  });
  return businessId;
}

/** Writes a fake image file for a business and records it in business_media. */
function addImage(world: TestWorld, businessId: number): string {
  const businessFolder = path.join(world.mediaRoot, String(businessId));
  mkdirSync(businessFolder, { recursive: true });
  const filePath = path.join(businessFolder, "portrait.jpg");
  writeFileSync(filePath, "fake image");
  insertBusinessMedia(world.db, { businessId, source: "vrisko", kind: "portrait", filePath });
  return filePath;
}

test("the retention periods are the Owner's decision", () => {
  assert.equal(PROSPECT_RETENTION_DAYS, 365);
  assert.equal(RAW_EXTRAS_RETENTION_DAYS, 90);
});

test("purge deletes an old prospect with its sources, media, catalog rows and image files", () =>
  withTempWorld((world) => {
    const oldId = addBusiness(world, "Old Prospect", 400, 400);
    const imagePath = addImage(world, oldId);
    upsertCatalogItem(world.db, {
      businessId: oldId, vertical: "doctor", slug: "visit", name: "Visit", source: "vrisko",
    });

    const result = applyPurgePlan(world.db, buildPurgePlan(world.db, NOW), world.mediaRoot);

    assert.equal(result.prospectsDeleted, 1);
    assert.equal(getBusinessById(world.db, oldId), undefined);
    assert.deepEqual(listBusinessSources(world.db, oldId), []);
    assert.deepEqual(listBusinessMedia(world.db, oldId), []);
    assert.deepEqual(listCatalogItems(world.db, oldId), []);
    assert.equal(existsSync(imagePath), false);
    assert.equal(existsSync(path.join(world.mediaRoot, String(oldId))), false);
  }));

test("purge keeps a recent prospect, and a business whose source was scraped recently", () =>
  withTempWorld((world) => {
    const recentId = addBusiness(world, "Recent", 10, 10);
    const rescrapedId = addBusiness(world, "Rescraped Source", 400, 20);

    const plan = buildPurgePlan(world.db, NOW);

    assert.deepEqual(plan.prospects, []);
    applyPurgePlan(world.db, plan, world.mediaRoot);
    assert.ok(getBusinessById(world.db, recentId));
    assert.ok(getBusinessById(world.db, rescrapedId));
  }));

test("purge never deletes a client, however old, but still clears its old raw extras", () =>
  withTempWorld((world) => {
    const clientId = addBusiness(world, "Old Client", 800, 800);
    setBusinessIsClient(world.db, clientId, true);
    const imagePath = addImage(world, clientId);

    const result = applyPurgePlan(world.db, buildPurgePlan(world.db, NOW), world.mediaRoot);

    assert.equal(result.prospectsDeleted, 0);
    assert.ok(getBusinessById(world.db, clientId));
    assert.ok(existsSync(imagePath));
    const source = listBusinessSources(world.db, clientId)[0];
    assert.equal(source.raw_json, null);
    assert.equal(source.url, `https://example.test/${clientId}`, "the site-build fields stay");
  }));

test("raw extras: only sources older than 90 days are cleared, and deleted prospects are not double counted", () =>
  withTempWorld((world) => {
    const freshId = addBusiness(world, "Fresh", 5, 5);
    const staleId = addBusiness(world, "Stale Extras", 100, 100);
    addBusiness(world, "Gone", 500, 500);

    const plan = buildPurgePlan(world.db, NOW);

    assert.equal(plan.prospects.length, 1);
    assert.equal(plan.rawExtrasSourceIds.length, 1, "only Stale Extras; Gone is deleted whole");
    applyPurgePlan(world.db, plan, world.mediaRoot);
    assert.notEqual(listBusinessSources(world.db, freshId)[0].raw_json, null);
    assert.equal(listBusinessSources(world.db, staleId)[0].raw_json, null);
    assert.ok(getBusinessById(world.db, staleId), "a business with stale extras is kept");
  }));

test("dry run lists names and counts but changes nothing", () =>
  withTempWorld((world) => {
    const oldId = addBusiness(world, "Dr Old Name", 400, 400);
    const imagePath = addImage(world, oldId);

    const lines = runPurge(world.db, { dryRun: true, mediaRoot: world.mediaRoot, now: NOW });

    const text = lines.join("\n");
    assert.match(text, /dry run/);
    assert.match(text, /would delete 1 prospect/);
    assert.match(text, /Dr Old Name/);
    assert.match(text, /would delete 1 image file/);
    assert.ok(getBusinessById(world.db, oldId));
    assert.ok(existsSync(imagePath));
  }));

test("a real run says what was deleted", () =>
  withTempWorld((world) => {
    addBusiness(world, "Dr Old Name", 400, 400);

    const text = runPurge(world.db, { dryRun: false, mediaRoot: world.mediaRoot, now: NOW }).join("\n");

    assert.match(text, /deleted 1 prospect/);
    assert.match(text, /Dr Old Name/);
    assert.doesNotMatch(text, /would/);
  }));

test("image files outside the media folder are never deleted", () =>
  withTempWorld((world) => {
    const oldId = addBusiness(world, "Old", 400, 400);
    const outsideFolder = mkdtempSync(path.join(tmpdir(), "restoria-ingest-outside-"));
    const outsideFile = path.join(outsideFolder, "keep-me.jpg");
    writeFileSync(outsideFile, "not ours");
    insertBusinessMedia(world.db, { businessId: oldId, source: "vrisko", kind: "portrait", filePath: outsideFile });
    try {
      const result = applyPurgePlan(world.db, buildPurgePlan(world.db, NOW), world.mediaRoot);

      assert.ok(existsSync(outsideFile));
      assert.deepEqual(result.skippedPaths, [outsideFile]);
    } finally {
      rmSync(outsideFolder, { recursive: true, force: true });
    }
  }));

test("the database part of a purge is one transaction: a failure rolls everything back", () =>
  withTempWorld((world) => {
    const oldId = addBusiness(world, "Old", 400, 400);
    const plan = buildPurgePlan(world.db, NOW);
    // A source id that makes the second statement fail halfway through the transaction.
    const brokenPlan = { ...plan, rawExtrasSourceIds: [{} as unknown as number] };

    assert.throws(() => applyPurgePlan(world.db, brokenPlan, world.mediaRoot));

    assert.ok(getBusinessById(world.db, oldId), "the delete was rolled back");
  }));

test("an older database without is_client gets the column and every business counts as a prospect", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-migrate-"));
  const filePath = path.join(dir, "old.sqlite");
  try {
    const oldDb = new Database(filePath);
    oldDb.exec(
      `CREATE TABLE businesses (id INTEGER PRIMARY KEY AUTOINCREMENT, vertical TEXT NOT NULL, place_id TEXT,
        name TEXT NOT NULL, name_norm TEXT NOT NULL, area TEXT NOT NULL, city TEXT NOT NULL, lat REAL, lng REAL,
        phone TEXT, email TEXT, address TEXT, website_verdict TEXT, website_url TEXT,
        quality_score REAL NOT NULL DEFAULT 0, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL);
       INSERT INTO businesses (vertical, name, name_norm, area, city, first_seen_at, last_seen_at, updated_at)
       VALUES ('doctor', 'Old Row', 'old row', 'A', 'A', '2020-01-01', '2020-01-01', '2020-01-01');`,
    );
    oldDb.close();

    const migrated = openDatabase(filePath);
    keptAlive.push(migrated);
    assert.equal(getBusinessById(migrated, 1)?.is_client, 0);
    closeDatabase(openDatabase(filePath)); // opening twice must not fail on the existing column
    migrated.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mark-client finds a business by id or exact name, lists ambiguous names, and --undo reverses it", () =>
  withTempWorld((world) => {
    const firstId = addBusiness(world, "Dr Same", 1, 1);
    const otherAreaId = upsertBusiness(world.db, {
      vertical: "doctor", placeId: null, name: "Dr Same", nameNorm: "dr same", area: "Patra", city: "Patra", address: "1 Main St",
    });

    const ambiguous = markClientCommand(world.db, ["--name", "Dr Same"]);
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.lines.join("\n"), new RegExp(`--id ${otherAreaId}`));

    assert.equal(markClientCommand(world.db, ["--id", String(firstId)]).ok, true);
    assert.equal(getBusinessById(world.db, firstId)?.is_client, 1);
    assert.equal(markClientCommand(world.db, ["--id", String(firstId), "--undo"]).ok, true);
    assert.equal(getBusinessById(world.db, firstId)?.is_client, 0);
    assert.equal(markClientCommand(world.db, ["--id", "9999"]).ok, false);
    assert.equal(markClientCommand(world.db, []).ok, false);
  }));

test("purge --business-id erases one recent business completely, and leaves the others", () =>
  withTempWorld((world) => {
    const targetId = addBusiness(world, "Dr Erase Me", 1, 1);
    const otherId = addBusiness(world, "Dr Keep Me", 1, 1);
    const imagePath = addImage(world, targetId);
    const otherImagePath = addImage(world, otherId);

    const outcome = purgeCommand(world.db, ["--business-id", String(targetId)], world.mediaRoot);

    assert.equal(outcome.ok, true);
    assert.match(outcome.lines.join(" | "), /deleted #\d+ Dr Erase Me/);
    assert.equal(getBusinessById(world.db, targetId), undefined);
    assert.deepEqual(listBusinessSources(world.db, targetId), []);
    assert.deepEqual(listBusinessMedia(world.db, targetId), []);
    assert.equal(existsSync(imagePath), false);
    assert.ok(getBusinessById(world.db, otherId));
    assert.ok(existsSync(otherImagePath));
  }));

test("purge --business-id --dry-run changes nothing", () =>
  withTempWorld((world) => {
    const targetId = addBusiness(world, "Dr Dry", 1, 1);
    const imagePath = addImage(world, targetId);

    const outcome = purgeCommand(world.db, ["--business-id", String(targetId), "--dry-run"], world.mediaRoot);

    assert.equal(outcome.ok, true);
    assert.match(outcome.lines.join(" | "), /would delete #\d+ Dr Dry/);
    assert.ok(getBusinessById(world.db, targetId));
    assert.ok(existsSync(imagePath));
  }));

test("purge --business-id refuses a client unless --include-client is given", () =>
  withTempWorld((world) => {
    const clientId = addBusiness(world, "Dr Client", 1, 1);
    setBusinessIsClient(world.db, clientId, true);

    const refused = purgeCommand(world.db, ["--business-id", String(clientId)], world.mediaRoot);
    assert.equal(refused.ok, false);
    assert.match(refused.lines.join(" | "), /--include-client/);
    assert.ok(getBusinessById(world.db, clientId));

    const allowed = purgeCommand(world.db, ["--business-id", String(clientId), "--include-client"], world.mediaRoot);
    assert.equal(allowed.ok, true);
    assert.equal(getBusinessById(world.db, clientId), undefined);
  }));

test("purge --business-id rejects a missing, unknown or invalid id", () =>
  withTempWorld((world) => {
    addBusiness(world, "Dr Safe", 1, 1);

    assert.equal(purgeCommand(world.db, ["--business-id", "9999"], world.mediaRoot).ok, false);
    assert.equal(purgeCommand(world.db, ["--business-id", "abc"], world.mediaRoot).ok, false);
    assert.equal(purgeCommand(world.db, ["--business-id"], world.mediaRoot).ok, false);
    assert.equal(purgeCommand(world.db, ["--business-id", "0"], world.mediaRoot).ok, false);
    assert.equal((world.db.prepare("SELECT COUNT(*) AS n FROM businesses").get() as { n: number }).n, 1);
  }));

test("purge without --business-id still applies the retention rules", () =>
  withTempWorld((world) => {
    const oldId = addBusiness(world, "Dr Old", 400, 400);
    const recentId = addBusiness(world, "Dr Recent", 1, 1);

    const outcome = purgeCommand(world.db, [], world.mediaRoot);

    assert.equal(outcome.ok, true);
    assert.equal(getBusinessById(world.db, oldId), undefined);
    assert.ok(getBusinessById(world.db, recentId));
  }));
