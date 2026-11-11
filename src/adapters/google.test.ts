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
  const scrape = parseGoogleReviews(REVIEWS_HTML, PROFILE_URL);
  assert.ok(scrape);
  assert.equal(scrape.average, 4.7);
  assert.equal(scrape.count, 1234);
  assert.deepEqual(scrape.reviews, [
    {
      author: "Ελένη Μ.",
      stars: 5,
      text: "Εξαιρετικός γιατρός & πολύ ευγενικός.",
      originalDate: "πριν από 2 μήνες",
      sourceUrl: "https://www.google.com/maps/reviews/data=!4m8!1m1",
      source: "Google",
    },
    { author: "Nick P.", stars: 4, text: "Quick appointment.", originalDate: "3 weeks ago", sourceUrl: PROFILE_URL, source: "Google" },
  ]);
});

test("parseGoogleReviews reads a hand-made JSON capture and drops reviews the engine would refuse", () => {
  const scrape = parseGoogleReviews(REVIEWS_JSON, PROFILE_URL);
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
  assert.equal(parseGoogleReviews("<div>Before you continue to Google</div>", PROFILE_URL), null);
  assert.equal(parseGoogleReviews("", PROFILE_URL), null);
  assert.equal(parseGoogleReviews("{ not json", PROFILE_URL), null);
  assert.equal(parseGoogleReviews(JSON.stringify({ average: 9, count: 3, reviews: [] }), PROFILE_URL), null);
});

test("parseGoogleReviews keeps an aggregate with no review cards", () => {
  const scrape = parseGoogleReviews('<div class="fontDisplayLarge">4,9</div><span>87 reviews</span>', PROFILE_URL);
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
  const scrape = await adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: REVIEWS_HTML });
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
  await assert.rejects(adapter.scrapeReviews({ profileUrl: PROFILE_URL, manualCapture: "<div>nothing</div>" }), /no rating/);
});
