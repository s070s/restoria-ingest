import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanScrapedPhone, isRestoriaEmail, isRestoriaPhone } from "./restoria-formats.js";

test("isRestoriaPhone: the formats Restoria accepts, and what it refuses", () => {
  for (const ok of ["210 1234567", "+30 210 1234567", "(210) 123-4567", "210.123.4567"]) assert.equal(isRestoriaPhone(ok), true, ok);
  for (const bad of ["", "1234", "210 1234567 εσωτ. 2", "30+ 210", "tel 210"]) assert.equal(isRestoriaPhone(bad), false, bad);
});

test("cleanScrapedPhone: drops labels, keeps the first number, lists the others", () => {
  assert.deepEqual(cleanScrapedPhone("Τηλ.: 210 1234567"), { phone: "210 1234567", others: [] });
  assert.deepEqual(cleanScrapedPhone("Tel:  +30  210 1234567"), { phone: "+30 210 1234567", others: [] });
  assert.deepEqual(cleanScrapedPhone("210 1234567, Κιν. 697 1234567"), { phone: "210 1234567", others: ["697 1234567"] });
  assert.deepEqual(cleanScrapedPhone("210 1234567 ή 697 1234567"), { phone: "210 1234567", others: ["697 1234567"] });
  assert.deepEqual(cleanScrapedPhone("210 1234567 / 697 1234567"), { phone: "210 1234567", others: ["697 1234567"] });
});

test("isRestoriaEmail: one plain address only", () => {
  assert.equal(isRestoriaEmail("info@example.gr"), true);
  for (const bad of ["info@x.gr, b@y.gr", "info@", "a..b@x.gr", "info at x.gr"]) assert.equal(isRestoriaEmail(bad), false, bad);
});

test("cleanScrapedPhone: nothing readable gives an empty phone", () => {
  assert.deepEqual(cleanScrapedPhone(null), { phone: "", others: [] });
  assert.deepEqual(cleanScrapedPhone("καλέστε μας"), { phone: "", others: [] });
  assert.deepEqual(cleanScrapedPhone("210 1234567 εσωτ. 2; 12"), { phone: "", others: [] });
});
