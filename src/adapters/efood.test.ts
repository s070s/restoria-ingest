import assert from "node:assert/strict";
import { test } from "node:test";
import { mapEfoodCategory, parseEfoodJsonLd, parseEfoodPrice } from "./efood.js";

// A trimmed, real shape captured 2026-09-07 from Ymittos's own e-food listing.
const REAL_SHAPE_JSON_LD = [
  { "@type": "Organization", name: "efood" },
  { "@type": "BreadcrumbList", itemListElement: [] },
  {
    "@type": "Restaurant",
    address: {
      "@type": "PostalAddress",
      addressCountry: "Greece",
      addressLocality: "Ηλιούπολη",
      postalCode: "16345",
      addressRegion: "Αθήνα",
      streetAddress: "Λεωφόρος Ειρήνης 12",
    },
    image: "https://cdn.e-food.gr/cdn-cgi/image/f=auto/shop/8568900/cover",
    name: "Ψητοπωλείο ο Υμηττός",
    servesCuisine: ["Σουβλάκια", "Ψητά - Grill", "Σαλάτες"],
    geo: { "@type": "GeoCoordinates", latitude: 37.937654, longitude: 23.756325 },
  },
];

test("parseEfoodJsonLd extracts the Restaurant block, ignoring Organization/BreadcrumbList", () => {
  const fields = parseEfoodJsonLd(REAL_SHAPE_JSON_LD);
  assert.equal(fields.name, "Ψητοπωλείο ο Υμηττός");
  assert.equal(fields.street, "Λεωφόρος Ειρήνης 12");
  assert.equal(fields.area, "Ηλιούπολη");
  assert.equal(fields.city, "Αθήνα");
  assert.equal(fields.lat, 37.937654);
  assert.equal(fields.lng, 23.756325);
  assert.deepEqual(fields.cuisines, ["Σουβλάκια", "Ψητά - Grill", "Σαλάτες"]);
});

test("parseEfoodJsonLd returns all-null/empty when no Restaurant block is present", () => {
  const fields = parseEfoodJsonLd([{ "@type": "Organization", name: "efood" }]);
  assert.equal(fields.name, null);
  assert.deepEqual(fields.cuisines, []);
});

test("parseEfoodPrice: a flat price has no priceLabel", () => {
  assert.deepEqual(parseEfoodPrice("4,30€"), { price: 4.3, priceLabel: null });
});

test("parseEfoodPrice: an 'Από X€' price keeps the label and uses X as the base price", () => {
  assert.deepEqual(parseEfoodPrice("Από 4,10€"), { price: 4.1, priceLabel: "Από 4,10€" });
});

test("mapEfoodCategory maps items into RestaurantCatalogItem shape with stable slugs", () => {
  const items = mapEfoodCategory(
    {
      name: "Δημοφιλέστερα",
      items: [
        { name: "Γύρος χοιρινός σε πίτα", description: "Πίτα γύρος χοιρινός", priceText: "Από 4,10€" },
      ],
    },
    "dimofilestera",
    (name) => name.toLowerCase().replace(/\s+/g, "-"),
    "2026-09-07T00:00:00Z",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].categorySlug, "dimofilestera");
  assert.equal(items[0].name.el, "Γύρος χοιρινός σε πίτα");
  assert.equal(items[0].price, 4.1);
  assert.equal(items[0].priceLabel, "Από 4,10€");
  assert.equal(items[0].source, "efood");
});
