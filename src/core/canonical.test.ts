import assert from "node:assert/strict";
import { test } from "node:test";
import { toDoctorContent, toRestaurantContent } from "./canonical.js";
import type { CanonicalBusiness } from "./canonical.js";

function restaurantFixture(): CanonicalBusiness {
  return {
    vertical: "restaurant",
    placeId: "place-123",
    name: "Ψητοπωλείο ο Υμηττός",
    nameNorm: "psitopoleio o ymittos",
    area: "Ηλιούπολη",
    city: "Αθήνα",
    coords: { value: { lat: 37.937654, lng: 23.756325 }, provenance: { source: "google", scrapedAt: "2026-09-07T00:00:00Z" } },
    phone: { value: "2109901234", provenance: { source: "google", scrapedAt: "2026-09-07T00:00:00Z" } },
    email: null,
    address: { value: "Λεωφόρος Ειρήνης 12", provenance: { source: "efood", scrapedAt: "2026-09-07T00:00:00Z" } },
    websiteVerdict: "NONE",
    websiteUrl: null,
    qualityScore: 0.8,
    presence: {
      efood: "https://www.e-food.gr/delivery/ilioupoli/psitopoleio-o-ymittos-8568900",
      wolt: "https://wolt.com/en/grc/athens/restaurant/o-ymittos",
      google: "https://www.google.com/search?q=o+ymittos",
      googleMaps: "https://www.google.com/maps/place/o-ymittos/@37.937654,23.756325,17z",
    },
    firstSeenAt: "2026-08-01T00:00:00Z",
    lastSeenAt: "2026-09-07T00:00:00Z",
    catalog: {
      categories: [{ slug: "souvlakia", name: { el: "Σουβλάκια", en: "" }, order: 0 }],
      items: [
        {
          slug: "gyros-xoirino-pita",
          categorySlug: "souvlakia",
          name: { el: "Γύρος χοιρινός σε πίτα", en: "" },
          description: { el: "Πίτα γύρος χοιρινός", en: "" },
          price: 4.1,
          priceLabel: "Από 4,10€",
          photo: null,
          popular: true,
          source: "efood",
          scrapedAt: "2026-09-07T00:00:00Z",
        },
      ],
    },
  };
}

function doctorFixture(): CanonicalBusiness {
  return {
    vertical: "doctor",
    placeId: null,
    name: "Δρ. Ιωάννης Παπαδόπουλος",
    nameNorm: "dr ioannis papadopoulos",
    area: "Νέος Κόσμος",
    city: "Αθήνα",
    coords: null,
    phone: { value: "+302100000099", provenance: { source: "doctoranytime", scrapedAt: "2026-09-07T00:00:00Z" } },
    email: null,
    address: null,
    websiteVerdict: "MAYBE",
    websiteUrl: null,
    qualityScore: 0.5,
    presence: {
      doctoranytime: "https://www.doctoranytime.gr/d/Ourologos/papadopoulos",
      google: "https://www.google.com/search?q=papadopoulos+urologist",
      googleMaps: "https://www.google.com/maps/place/papadopoulos/@37.99,23.73,17z",
      xrysosOdigos: "https://www.xo.gr/profile/profile-999/el/",
      vrisko: "https://www.vrisko.gr/advdetails/xyz",
    },
    firstSeenAt: "2026-08-01T00:00:00Z",
    lastSeenAt: "2026-09-07T00:00:00Z",
    catalog: {
      doctorName: { el: "Δρ. Ιωάννης Παπαδόπουλος", en: "" },
      specialty: { el: "Ουρολόγος", en: "" },
      credentials: [{ title: { el: "Διδάκτωρ", en: "" }, year: 2010, institution: "ΕΚΠΑ" }],
      services: [
        { slug: "consultation", name: { el: "Συμβουλή", en: "" }, description: { el: "", en: "" }, duration: 20, icon: null, source: "doctoranytime", scrapedAt: "2026-09-07T00:00:00Z" },
      ],
      insurance: ["ΕΟΠΥΥ"],
      languages: ["el", "en"],
    },
  };
}

test("toRestaurantContent maps identity/contact/presence/catalog into content.json shape", () => {
  const mapped = toRestaurantContent(restaurantFixture());
  assert.equal(mapped.identity.name.el, "Ψητοπωλείο ο Υμηττός");
  assert.equal(mapped.identity.domain, null); // websiteVerdict is NONE, never claims a domain
  assert.equal(mapped.contact.phone, "2109901234");
  assert.equal(mapped.contact.address.full, "Λεωφόρος Ειρήνης 12");
  assert.equal(mapped.contact.address.area, "Ηλιούπολη");
  assert.deepEqual(mapped.contact.coords, { lat: 37.937654, lng: 23.756325 });
  assert.deepEqual(Object.keys(mapped.presence).sort(), ["efood", "google", "googleMaps", "wolt"]);
  assert.equal(mapped.catalog.categories.length, 1);
  assert.equal(mapped.catalog.items.length, 1);
  assert.equal(mapped.catalog.items[0].price, 4.1);
  assert.equal(mapped.catalog.items[0].needsTranslation, true); // name.en is ""
});

test("toRestaurantContent claims a domain only when the verdict is HAS", () => {
  const business = restaurantFixture();
  business.websiteVerdict = "HAS";
  business.websiteUrl = "https://www.o-ymittos.gr";
  const mapped = toRestaurantContent(business);
  assert.equal(mapped.identity.domain, "https://www.o-ymittos.gr");
});

test("toRestaurantContent throws on a doctor business", () => {
  assert.throws(() => toRestaurantContent(doctorFixture()), /toRestaurantContent called on a "doctor" business/);
});

test("toDoctorContent maps identity/contact/presence/practice into content.json shape", () => {
  const mapped = toDoctorContent(doctorFixture());
  assert.equal(mapped.identity.name.el, "Δρ. Ιωάννης Παπαδόπουλος");
  assert.equal(mapped.contact.phone, "+302100000099");
  assert.equal(mapped.contact.address.full, ""); // no address was scraped in this fixture
  assert.deepEqual(
    Object.keys(mapped.presence).sort(),
    ["doctoranytime", "google", "googleMaps", "vrisko", "xrysosOdigos"],
  );
  assert.equal(mapped.practice.doctorName.el, "Δρ. Ιωάννης Παπαδόπουλος");
  assert.equal(mapped.practice.specialty.el, "Ουρολόγος");
  assert.equal(mapped.practice.credentials.length, 1);
  assert.equal(mapped.practice.services.length, 1);
  assert.deepEqual(mapped.practice.insurance, ["ΕΟΠΥΥ"]);
  assert.equal(mapped.practice.registrationNo, null);
  assert.deepEqual(mapped.practice.expertise, []);
});

test("toDoctorContent throws on a restaurant business", () => {
  assert.throws(() => toDoctorContent(restaurantFixture()), /toDoctorContent called on a "restaurant" business/);
});
