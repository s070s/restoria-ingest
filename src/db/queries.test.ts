import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { closeDatabase, openDatabase } from "./index.js";
import {
  enqueueScrapeJob,
  findBusinessByNameAddress,
  findBusinessByPlaceId,
  getBusinessById,
  inTransaction,
  listBusinessSources,
  listCatalogItems,
  markScrapeJobStatus,
  upsertBusiness,
  upsertBusinessSource,
  upsertCatalogItem,
} from "./queries.js";

/** better-sqlite3 handles and statements made by these tests stay referenced until the
 * process exits: on Node 24 the garbage collector can crash the test process
 * ("(env) != nullptr") when it frees one mid-run. At exit they are freed safely. */
const keptAlive: unknown[] = [];
function keepAlive<T>(value: T): T {
  keptAlive.push(value);
  return value;
}

function withTempDb<T>(run: (db: ReturnType<typeof openDatabase>) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-test-"));
  const db = keepAlive(openDatabase(path.join(dir, "test.sqlite")));
  try {
    return run(db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("schema round-trip: insert a business + source + catalog item, read them back", () => {
  withTempDb((db) => {
    const businessId = upsertBusiness(db, {
      vertical: "doctor",
      placeId: "place-123",
      name: "Ιατρείο Παπαδόπουλος",
      nameNorm: "iatreio papadopoulos",
      area: "Ηλιούπολη",
      city: "Αθήνα",
    });

    upsertBusinessSource(db, {
      businessId,
      source: "google",
      url: "https://maps.google.com/?cid=1",
      rawJson: { rating: 4.7 },
    });

    upsertCatalogItem(db, {
      businessId,
      vertical: "doctor",
      slug: "visit",
      name: "Επίσκεψη",
      price: 60,
      source: "doctoranytime",
    });

    const found = findBusinessByPlaceId(db, "place-123");
    assert.ok(found);
    assert.equal(found?.name, "Ιατρείο Παπαδόπουλος");
    assert.equal(found?.area, "Ηλιούπολη");

    const sources = listBusinessSources(db, businessId);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].source, "google");
    assert.deepEqual(JSON.parse(sources[0].raw_json ?? "null"), { rating: 4.7 });

    const items = listCatalogItems(db, businessId);
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, "visit");
    assert.equal(items[0].price, 60);
  });
});

test("upsertBusiness is idempotent on place_id — a re-scrape updates in place", () => {
  withTempDb((db) => {
    const id1 = upsertBusiness(db, {
      vertical: "doctor",
      placeId: "place-abc",
      name: "A",
      nameNorm: "a",
      area: "X",
      city: "Y",
    });
    const id2 = upsertBusiness(db, {
      vertical: "doctor",
      placeId: "place-abc",
      name: "A updated",
      nameNorm: "a",
      area: "X",
      city: "Y",
    });

    assert.equal(id1, id2);
    assert.equal(findBusinessByPlaceId(db, "place-abc")?.name, "A updated");
  });
});

test("upsertBusiness falls back to (name_norm, address) when place_id is absent", () => {
  withTempDb((db) => {
    const id1 = upsertBusiness(db, {
      vertical: "doctor",
      placeId: null,
      name: "Dr. X",
      nameNorm: "dr x",
      area: "Athens",
      city: "Athens",
      address: "Main St 1",
    });
    const id2 = upsertBusiness(db, {
      vertical: "doctor",
      placeId: null,
      name: "Dr. X (updated)",
      nameNorm: "dr x",
      area: "Athens",
      city: "Athens",
      address: "Main St 1",
    });

    assert.equal(id1, id2);
  });
});

test("upsertBusiness with a null address is idempotent — a re-scrape updates in place", () => {
  withTempDb((db) => {
    // Instagram, Facebook and TikTok pages never give a street address.
    const noAddressBusiness = {
      vertical: "doctor",
      placeId: null,
      name: "Dr. Central",
      nameNorm: "dr central",
      area: "Athens",
      city: "Athens",
    };
    const id1 = upsertBusiness(db, noAddressBusiness);
    const id2 = upsertBusiness(db, { ...noAddressBusiness, phone: "2101234567" });

    assert.equal(id1, id2);
    const { n } = keepAlive(db.prepare("SELECT COUNT(*) AS n FROM businesses")).get() as { n: number };
    assert.equal(n, 1);
    assert.equal(getBusinessById(db, id1)?.phone, "2101234567");
  });
});

test("findBusinessByNameAddress treats a null address as a value, not a wildcard", () => {
  withTempDb((db) => {
    const doctor = {
      vertical: "doctor",
      placeId: null,
      name: "Dr. X",
      nameNorm: "dr x",
      area: "Athens",
      city: "Athens",
    };
    const idWithoutAddress = upsertBusiness(db, doctor);
    const idWithAddress = upsertBusiness(db, { ...doctor, address: "Main St 1" });
    assert.notEqual(idWithoutAddress, idWithAddress);

    assert.equal(findBusinessByNameAddress(db, "dr x", null)?.id, idWithoutAddress);
    assert.equal(findBusinessByNameAddress(db, "dr x", "Main St 1")?.id, idWithAddress);
    assert.equal(findBusinessByNameAddress(db, "dr x", "Other St 2"), undefined);
  });
});

test("openDatabase applies WAL + synchronous=NORMAL; closeDatabase closes the handle", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "restoria-ingest-test-"));
  const db = keepAlive(openDatabase(path.join(dir, "test.sqlite")));
  try {
    assert.equal(keepAlive(db.prepare("PRAGMA journal_mode")).pluck().get(), "wal");
    // SQLite reports synchronous as a number: 1 = NORMAL.
    assert.equal(keepAlive(db.prepare("PRAGMA synchronous")).pluck().get(), 1);
  } finally {
    closeDatabase(db);
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(db.open, false);
});

test("inTransaction rolls back every write when the work throws", () => {
  withTempDb((db) => {
    assert.throws(
      () =>
        inTransaction(db, () => {
          upsertBusiness(db, {
            vertical: "doctor",
            placeId: null,
            name: "Dr. Rollback",
            nameNorm: "dr rollback",
            area: "Athens",
            city: "Athens",
          });
          throw new Error("boom");
        }),
      /boom/,
    );
    const row = keepAlive(db.prepare("SELECT COUNT(*) AS count FROM businesses")).get() as { count: number };
    assert.equal(row.count, 0);
  });
});

test("prepared statements are compiled once per handle and then reused", () => {
  withTempDb((db) => {
    let prepareCalls = 0;
    const originalPrepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      prepareCalls += 1;
      return originalPrepare(sql);
    }) as typeof db.prepare;

    findBusinessByPlaceId(db, "place-1");
    findBusinessByPlaceId(db, "place-2");
    findBusinessByPlaceId(db, "place-3");

    assert.equal(prepareCalls, 1);
  });
});

test("enqueueScrapeJob is idempotent while a job is pending", () => {
  withTempDb((db) => {
    const job = { target: '{"profileUrl":"https://example.test/a"}', source: "fixture" };
    const first = enqueueScrapeJob(db, job);
    const second = enqueueScrapeJob(db, job);

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.id, first.id);
    const row = keepAlive(db.prepare("SELECT COUNT(*) AS count FROM scrape_jobs")).get() as { count: number };
    assert.equal(row.count, 1);
  });
});

test("a done job does not block re-enqueueing the same target", () => {
  withTempDb((db) => {
    const job = { target: '{"profileUrl":"https://example.test/a"}', source: "fixture" };
    const first = enqueueScrapeJob(db, job);
    markScrapeJobStatus(db, first.id, "done");
    const again = enqueueScrapeJob(db, job);

    assert.equal(again.created, true);
    assert.notEqual(again.id, first.id);
    const row = keepAlive(db.prepare("SELECT COUNT(*) AS count FROM scrape_jobs")).get() as { count: number };
    assert.equal(row.count, 2);
  });
});
