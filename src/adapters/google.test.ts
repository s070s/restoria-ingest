import assert from "node:assert/strict";
import { test } from "node:test";
import { CircuitBreaker, SourceQueue } from "../core/browser.js";
import { createGoogleAdapter, extractGooglePlaceFields, parseGoogleReviews, scrapeReviewsFromPage } from "./google.js";
import { withFixturePage } from "./_test-helpers.js";

const FIXTURE_HTML = `
  <div data-attrid="title">Ιατρείο Δρ Παπαδόπουλος</div>
  <div data-attrid="kc:/collection/knowledge_panels/has_phone:phone">2109901234</div>
  <span data-attrid="kc:/local:third party url">
    <a href="https://www.doctoranytime.gr/d/Kardiologos/papadopoulos-nikos">doctoranytime.gr</a>
  </span>
  <a href="https://www.google.com/maps/place/Foo/@37.937654,23.756325,17z/data=xyz">Δείτε στο Google Maps</a>
`;

test("extractGooglePlaceFields reads name, phone, website field, and maps coords", async () => {
  const fields = await withFixturePage(FIXTURE_HTML, extractGooglePlaceFields);
  assert.equal(fields.name, "Ιατρείο Δρ Παπαδόπουλος");
  assert.equal(fields.phone, "2109901234");
  assert.equal(
    fields.websiteUrl,
    "https://www.doctoranytime.gr/d/Kardiologos/papadopoulos-nikos",
  );
  assert.equal(
    fields.googleMapsUrl,
    "https://www.google.com/maps/place/Foo/@37.937654,23.756325,17z/data=xyz",
  );
  assert.equal(fields.lat, 37.937654);
  assert.equal(fields.lng, 23.756325);
});

test("extractGooglePlaceFields returns nulls when the panel is missing fields", async () => {
  const fields = await withFixturePage("<div>no panel here</div>", extractGooglePlaceFields);
  assert.equal(fields.name, null);
  assert.equal(fields.phone, null);
  assert.equal(fields.websiteUrl, null);
  assert.equal(fields.googleMapsUrl, null);
  assert.equal(fields.lat, null);
  assert.equal(fields.lng, null);
});

test("a website field that is itself a directory-profile link classifies as NONE end-to-end", async () => {
  const { classifyWebsiteCandidate } = await import("./_shared.js");
  const fields = await withFixturePage(FIXTURE_HTML, extractGooglePlaceFields);
  const verdict = classifyWebsiteCandidate(fields.websiteUrl);
  assert.equal(verdict.verdict, "NONE");
});

// --- reviews (RS-p04-01) ---

const PROFILE_URL = "https://www.google.com/maps/place/Foo/@37.937654,23.756325,17z/data=xyz";

/** The capture moment of the review tests; a relative review date is computed from it in UTC. */
const CAPTURED_AT = "2026-09-07T10:30:00.000Z";

// An invented but Google-shaped reviews panel (the `d4r55`/`rsqaWe`/`wiI7pd` class names and the
// `data-review-id` attribute are the long-documented ones; re-verify against a real capture, see google.ts).
const REVIEWS_HTML = `
  <div class="fontDisplayLarge">4,7</div>
  <div role="img" aria-label="4,7 αστέρια"></div>
  <button aria-label="1.234 κριτικές">1.234 κριτικές</button>
  <div data-review-id="ChdDSUhNMG9n1">
    <a href="https://www.google.com/maps/reviews/data=!4m8!1m1" aria-label="Ελένη Μ."></a>
    <div class="d4r55">Ελένη Μ.</div>
    <span role="img" aria-label="5 αστέρια"></span>
    <span class="rsqaWe">πριν από 2 μήνες</span>
    <span class="wiI7pd">Εξαιρετικός γιατρός &amp; πολύ ευγενικός.</span>
  </div>
  <div data-review-id="ChdDSUhNMG9n2">
    <div class="d4r55">Nick P.</div>
    <span role="img" aria-label="4 stars"></span>
    <span class="rsqaWe">3 weeks ago</span>
    <span class="wiI7pd">Quick appointment.</span>
  </div>
  <div data-review-id="ChdDSUhNMG9n3">
    <div class="d4r55">Only Stars</div>
    <span role="img" aria-label="5 stars"></span>
    <span class="rsqaWe">a year ago</span>
  </div>
`;

const REVIEWS_JSON = JSON.stringify({
  average: 4.5,
  count: 12,
  reviews: [
    { author: "Μαρία Κ.", stars: 5, text: "Άψογη εξυπηρέτηση.", originalDate: "12/08/2026", sourceUrl: "https://www.google.com/maps/reviews/data=!1" },
    { author: "Bad Stars", stars: 7, text: "out of range", originalDate: "x", sourceUrl: "" },
    { author: "", stars: 4, text: "no author", originalDate: "x", sourceUrl: "" },
    { author: "Γιώργος Α.", stars: 4, text: "Καλή εμπειρία.", originalDate: "27/07/2026" },
  ],
});

test("parseGoogleReviews reads the average, the count and every review of a captured panel", () => {
  const scrape = parseGoogleReviews(REVIEWS_HTML, PROFILE_URL, CAPTURED_AT);
  assert.ok(scrape);
  assert.equal(scrape.average, 4.7);
  assert.equal(scrape.count, 1234);
  assert.deepEqual(scrape.reviews, [
    {
      author: "Ελένη Μ.",
      stars: 5,
      text: "Εξαιρετικός γιατρός & πολύ ευγενικός.",
      originalDate: "07/2026", // "πριν από 2 μήνες" counted from CAPTURED_AT
      sourceUrl: "https://www.google.com/maps/reviews/data=!4m8!1m1",
      source: "Google",
    },
    { author: "Nick P.", stars: 4, text: "Quick appointment.", originalDate: "08/2026", sourceUrl: PROFILE_URL, source: "Google" },
  ]);
});

test("parseGoogleReviews reads a hand-made JSON capture and drops reviews the engine would refuse", () => {
  const scrape = parseGoogleReviews(REVIEWS_JSON, PROFILE_URL, CAPTURED_AT);
  assert.ok(scrape);
  assert.equal(scrape.average, 4.5);
  assert.equal(scrape.count, 12);
  assert.deepEqual(
    scrape.reviews.map((review) => [review.author, review.stars, review.sourceUrl, review.source]),
    [
      ["Μαρία Κ.", 5, "https://www.google.com/maps/reviews/data=!1", "Google"],
      ["Γιώργος Α.", 4, PROFILE_URL, "Google"],
    ],
  );
});

test("parseGoogleReviews returns null when the capture has no rating (a consent wall, an empty page, broken JSON)", () => {
  assert.equal(parseGoogleReviews("<div>Before you continue to Google</div>", PROFILE_URL, CAPTURED_AT), null);
  assert.equal(parseGoogleReviews("", PROFILE_URL, CAPTURED_AT), null);
  assert.equal(parseGoogleReviews("{ not json", PROFILE_URL, CAPTURED_AT), null);
  assert.equal(parseGoogleReviews(JSON.stringify({ average: 9, count: 3, reviews: [] }), PROFILE_URL, CAPTURED_AT), null);
});

test("parseGoogleReviews keeps an aggregate with no review cards", () => {
  const scrape = parseGoogleReviews('<div class="fontDisplayLarge">4,9</div><span>87 reviews</span>', PROFILE_URL, CAPTURED_AT);
  assert.deepEqual(scrape, { average: 4.9, count: 87, reviews: [] });
});

type ReviewsPage = Parameters<typeof scrapeReviewsFromPage>[0];

/** A browser page stand-in for the live path: `goto` answers `status`, the page text and HTML are the given ones. */
function fakeReviewsPage(status: number, bodyText: string, html: string): ReviewsPage {
  return {
    goto: async () => ({ status: () => status }),
    evaluate: async () => bodyText,
    content: async () => html,
  } as unknown as ReviewsPage;
}

test("scrapeReviewsFromPage parses the page's HTML when the visit is not blocked", async () => {
  const circuitBreaker = new CircuitBreaker();
  const scrape = await scrapeReviewsFromPage(fakeReviewsPage(200, "normal page", REVIEWS_HTML), { profileUrl: PROFILE_URL }, {
    source: "google",
    circuitBreaker,
  });
  assert.equal(scrape.count, 1234);
  assert.equal(scrape.reviews.length, 2);
  assert.equal(circuitBreaker.isOpen("google"), false);
});

test("scrapeReviewsFromPage trips the circuit breaker on a block, like the place scrape does", async () => {
  for (const [status, bodyText, reason] of [
    [429, "", "http429"],
    [200, "Our systems have detected unusual traffic", "unusual_traffic"],
    [200, "Please solve the CAPTCHA", "captcha"],
  ] as const) {
    const circuitBreaker = new CircuitBreaker();
    await assert.rejects(
      scrapeReviewsFromPage(fakeReviewsPage(status, bodyText, REVIEWS_HTML), { profileUrl: PROFILE_URL }, { source: "google", circuitBreaker }),
      new RegExp(reason),
    );
    assert.equal(circuitBreaker.isOpen("google"), true, reason);
    assert.equal(circuitBreaker.getState("google")?.reason, reason);
  }
});

test("scrapeReviewsFromPage throws when the page holds no rating", async () => {
  await assert.rejects(
    scrapeReviewsFromPage(fakeReviewsPage(200, "consent", "<div>consent</div>"), { profileUrl: PROFILE_URL }, { source: "google" }),
    /no rating/,
  );
});

test("adapter.scrapeReviews uses a manual capture first, without opening a browser or visiting Google", async () => {
  const circuitBreaker = new CircuitBreaker();
  circuitBreaker.trip("google", "http429"); // an open breaker must not stop a capture that was made by hand
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir", circuitBreaker });
  const scrape = await adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: REVIEWS_HTML, capturedAt: CAPTURED_AT });
  assert.equal(scrape.average, 4.7);
  assert.equal(scrape.reviews.length, 2);
});

test("adapter.scrapeReviews without a capture refuses to go live while the circuit breaker is open", async () => {
  const circuitBreaker = new CircuitBreaker();
  circuitBreaker.trip("google", "captcha");
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir", circuitBreaker });
  await assert.rejects(adapter.scrapeReviews({ profileUrl: PROFILE_URL }), /circuit breaker open/);
});

test("adapter.scrapeReviews throws when a manual capture holds no rating", async () => {
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir" });
  await assert.rejects(adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: "<div>nothing</div>", capturedAt: CAPTURED_AT }), /no rating/);
});

// --- review dates, adversarial input, nested text (review findings) ---

function reviewDateOf(originalDate: string, capturedAt: string = CAPTURED_AT): string | undefined {
  const json = JSON.stringify({
    average: 4.5,
    count: 1,
    reviews: [{ author: "A", stars: 5, text: "Fine.", originalDate }],
  });
  return parseGoogleReviews(json, PROFILE_URL, capturedAt)?.reviews[0]?.originalDate;
}

test("a relative review date becomes MM/YYYY from the capture date (UTC), in English and Greek", () => {
  const cases: [string, string][] = [
    ["2 months ago", "07/2026"],
    ["a month ago", "08/2026"],
    ["3 weeks ago", "08/2026"],
    ["a week ago", "08/2026"],
    ["5 days ago", "09/2026"],
    ["7 days ago", "08/2026"],
    ["a year ago", "2025"],
    ["2 years ago", "2024"],
    ["πριν από 2 μήνες", "07/2026"],
    ["πριν από έναν μήνα", "08/2026"],
    ["πριν από 1 εβδομάδα", "08/2026"],
    ["πριν από 3 εβδομάδες", "08/2026"],
    ["πριν από μία εβδομάδα", "08/2026"],
    ["πριν από 4 ημέρες", "09/2026"],
    ["πριν από 8 ημέρες", "08/2026"],
    ["πριν από ένα χρόνο", "2025"],
    ["πριν από 3 χρόνια", "2023"],
    ["πριν από 2 έτη", "2024"],
    ["yesterday", "09/2026"],
    ["today", "09/2026"],
    ["χθες", "09/2026"],
    ["σήμερα", "09/2026"],
    ["Edited 2 months ago", "07/2026"],
    ["Edited a week ago", "08/2026"],
    ["Επεξεργάστηκε πριν από 2 μήνες", "07/2026"],
    ["Επεξεργάστηκε πριν από έναν χρόνο", "2025"],
  ];
  for (const [phrase, expected] of cases) {
    assert.equal(reviewDateOf(phrase), expected, phrase);
  }
});

test("relative review dates cross month and year boundaries correctly", () => {
  assert.equal(reviewDateOf("a day ago", "2026-03-01T00:30:00.000Z"), "02/2026");
  assert.equal(reviewDateOf("a month ago", "2026-03-31T23:59:00.000Z"), "02/2026");
  assert.equal(reviewDateOf("πριν από 2 μήνες", "2026-01-15T12:00:00.000Z"), "11/2025");
  assert.equal(reviewDateOf("3 weeks ago", "2026-01-10T12:00:00.000Z"), "12/2025");
  assert.equal(reviewDateOf("a year ago", "2024-02-29T12:00:00.000Z"), "2023");
  assert.equal(reviewDateOf("yesterday", "2026-03-01T00:30:00.000Z"), "02/2026");
  assert.equal(reviewDateOf("χθες", "2026-01-01T00:30:00.000Z"), "12/2025");
  assert.equal(reviewDateOf("today", "2026-03-01T00:30:00.000Z"), "03/2026");
});

test("a year-old review keeps the same date whatever month the capture was made in (no drifting duplicate keys)", () => {
  for (const month of ["01", "06", "09", "12"]) {
    assert.equal(reviewDateOf("a year ago", `2026-${month}-15T12:00:00.000Z`), "2025", month);
    assert.equal(reviewDateOf("πριν από 2 χρόνια", `2026-${month}-15T12:00:00.000Z`), "2024", month);
  }
});

test("an absolute review date stays unchanged and an unknown one becomes empty", () => {
  assert.equal(reviewDateOf("12/08/2026"), "12/08/2026");
  assert.equal(reviewDateOf("08/2026"), "08/2026");
  assert.equal(reviewDateOf("2026-08-12"), "2026-08-12");
  assert.equal(reviewDateOf("2025"), "2025"); // a stored year (what "a year ago" became) stays
  assert.equal(reviewDateOf("last Tuesday-ish"), "");
  assert.equal(reviewDateOf(""), "");
});

test("a page with a huge run of unfinished tags parses in under 200 ms", () => {
  const head = '<div class="fontDisplayLarge">4,7</div><span>9 reviews</span>';
  const card = (textClass: string, content: string) =>
    `${head}<div data-review-id="R1"><div class="d4r55">A</div><span aria-label="5 stars"></span><span class="${textClass}">${content}`;
  const adversarialPages = [
    `${head}${"<a".repeat(500_000)}`,
    `${head}${"data-review-id=".repeat(65_000)}`,
    `${head}${"<a data-review-id=".repeat(55_000)}`,
    // an unfinished review text, then unfinished tags (the walk for its closing tag)
    card("wiI7pd", "fine ".concat("<a".repeat(500_000))),
    // a finished review text full of unfinished tags (the tag stripping)
    card("wiI7pd", `${"<a".repeat(500_000)}</span>`),
    // a rating count with a huge run of digits, dots and commas before any word
    `<div class="fontDisplayLarge">4,7</div>${"1.,".repeat(350_000)}`,
    // a rating figure class repeated with no tag end
    `${'<div class="fontDisplayLarge"'.repeat(35_000)}`,
    // a card id attribute with no end
    `${head}${'<div data-review-id="'.repeat(45_000)}`,
  ];
  for (const page of adversarialPages) {
    const started = performance.now();
    parseGoogleReviews(page, PROFILE_URL, CAPTURED_AT);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 200, `took ${Math.round(elapsed)} ms on page ${adversarialPages.indexOf(page)}`);
  }
});

test("parseGoogleReviews never throws for a JSON capture, whatever the reviews hold", () => {
  const reviewLists = ["[null]", '[1,"x",[],null]', '"nope"', "null"];
  for (const reviews of reviewLists) {
    const json = `{"average":4.5,"count":2,"reviews":${reviews}}`;
    assert.deepEqual(parseGoogleReviews(json, PROFILE_URL, CAPTURED_AT), { average: 4.5, count: 2, reviews: [] }, json);
  }
  for (const json of ["null", "[]", "5", '"text"']) {
    assert.doesNotThrow(() => parseGoogleReviews(json, PROFILE_URL, CAPTURED_AT), json);
  }
});

test("a review text with nested tags is read to its matching closing tag", () => {
  const html = `
    <div class="fontDisplayLarge">4,7</div><span>9 reviews</span>
    <div data-review-id="n1">
      <div class="d4r55">Nested N.</div>
      <span role="img" aria-label="5 stars"></span>
      <span class="rsqaWe">a month ago</span>
      <span class="wiI7pd">foo <span>bar</span> baz <b>bold</b> &amp; <span>more <span>deep</span></span> end</span>
    </div>`;
  const scrape = parseGoogleReviews(html, PROFILE_URL, CAPTURED_AT);
  assert.equal(scrape?.reviews[0]?.text, "foo bar baz bold & more deep end");
  assert.equal(scrape?.reviews[0]?.originalDate, "08/2026");
});

test("adapter.scrapeReviews dates relative reviews from the capture date of the target", async () => {
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir" });
  const scrape = await adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: REVIEWS_HTML, capturedAt: "2026-01-15T12:00:00.000Z" });
  assert.deepEqual(
    scrape.reviews.map((review) => review.originalDate),
    ["11/2025", "12/2025"],
  );
});

test("a nested element with the review's own id does not split the review", () => {
  const html = `
    <div class="fontDisplayLarge">4,7</div><span>9 reviews</span>
    <div data-review-id="R1">
      <div class="d4r55">Maria K.</div>
      <span role="img" aria-label="5 stars"></span>
      <span class="rsqaWe">a month ago</span>
      <button data-review-id="R1" aria-label="More">More</button>
      <span class="wiI7pd">Great visit.</span>
    </div>
    <div data-review-id="R2">
      <div class="d4r55">Nick P.</div>
      <span role="img" aria-label="4 stars"></span>
      <span class="wiI7pd">Quick.</span>
    </div>`;
  const scrape = parseGoogleReviews(html, PROFILE_URL, CAPTURED_AT);
  assert.deepEqual(
    scrape?.reviews.map((review) => [review.author, review.text, review.originalDate]),
    [
      ["Maria K.", "Great visit.", "08/2026"],
      ["Nick P.", "Quick.", ""],
    ],
  );
});

test("adapter.scrapeReviews refuses a manual capture whose capture date is not a date", async () => {
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir" });
  await assert.rejects(adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: REVIEWS_HTML, capturedAt: "last tuesday" }), /capturedAt.*not a valid date/);
});

test("adapter.scrapeReviews refuses a manual capture without its capture date, so a relative date is never counted from today", async () => {
  const adapter = createGoogleAdapter({ queue: new SourceQueue(), profileDir: "unused-profile-dir" });
  await assert.rejects(adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: REVIEWS_HTML }), /capturedAt/);
});
