import test from "node:test";
import assert from "node:assert/strict";

import {
  STORE_LIMITS,
  URL_PATTERN,
  bundleListing,
  checklistLines,
  loadListing,
  renderListingMarkdown,
  storeImages,
  textLengths,
  validateListing,
} from "../tools/store-listing.mjs";
import { validateListingImages } from "../tools/validate-packages.mjs";

const listing = loadListing();

test("the committed listing satisfies every store limit", () => {
  const { errors } = validateListing(listing);
  assert.deepEqual(errors, []);
});

test("the committed images exist at the declared pixel sizes", () => {
  assert.deepEqual(validateListingImages(listing), []);
});

test("the text lengths fit the store fields", () => {
  const lengths = textLengths(listing);
  assert.ok(lengths.chromeShort <= STORE_LIMITS.chrome.shortDescription);
  assert.ok(lengths.edgeShort <= STORE_LIMITS.chrome.shortDescription);
  assert.ok(lengths.firefoxSummary <= STORE_LIMITS.firefox.summary);
  assert.ok(lengths.chromeDescription <= STORE_LIMITS.chrome.description.max);
  assert.ok(lengths.edgeDescription >= STORE_LIMITS.edge.description.min);
  assert.ok(lengths.edgeDescription <= STORE_LIMITS.edge.description.max);
  assert.ok(lengths.firefoxDescription <= STORE_LIMITS.firefox.description);
});

test("the Edge description contains no URL or bare domain", () => {
  assert.equal(URL_PATTERN.test(listing.stores.edge.description), false);
  const broken = structuredClone(listing);
  broken.stores.edge.description += "\n\nMore at https://exa.ai";
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("edge description contains a URL")));
});

test("the Edge description must clear the 250-character floor", () => {
  const broken = structuredClone(listing);
  broken.stores.edge.description = "Too short.";
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("edge description is 10")));
});

test("a screenshot in a size the store does not accept is rejected", () => {
  const broken = structuredClone(listing);
  broken.screenshots[0].width = 800;
  broken.screenshots[0].height = 600;
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("does not accept a 800x600 screenshot")), errors.join("\n"));
});

test("the AMO summary must not contain a URL", () => {
  const broken = structuredClone(listing);
  broken.stores.firefox.shortDescription += " https://github.com/VeigaPunk/searchxxt";
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("firefox summary contains a URL")));
});

test("an unknown AMO data-collection category is rejected", () => {
  const broken = structuredClone(listing);
  broken.stores.firefox.dataCollection.required.push("telemetry");
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes('unknown AMO data collection category "telemetry"')));
});

test("a listing whose store copy drifts from the manifest name is rejected", () => {
  const broken = structuredClone(listing);
  broken.stores.edge.name = "Search";
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("must match the top-level name")));
});

test("Chrome test instructions stay inside the dashboard limits", () => {
  const broken = structuredClone(listing);
  broken.stores.chrome.testInstructions.additional = "x".repeat(501);
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("chrome test additional is longer than 500")));
});

test("Chrome permission justifications stay inside 1,000 characters", () => {
  const broken = structuredClone(listing);
  broken.permissions[0].justification = "x".repeat(1001);
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("justification for storage is longer than 1000")));
});

test("each store bundle carries the images that store accepts", () => {
  const chrome = storeImages(listing, "chrome");
  assert.deepEqual(
    chrome.map((image) => image.role),
    ["store-icon", "screenshot-1", "screenshot-2", "screenshot-3", "small-promo-tile", "marquee"],
  );
  assert.deepEqual(
    [chrome.find((image) => image.role === "small-promo-tile").width, chrome.find((image) => image.role === "small-promo-tile").height],
    [440, 280],
  );

  const edge = storeImages(listing, "edge");
  const logo = edge.find((image) => image.role === "store-logo");
  assert.deepEqual([logo.width, logo.height], [300, 300]);
  assert.ok(edge.some((image) => image.role === "large-promo-tile"));

  const firefox = storeImages(listing, "firefox");
  assert.ok(firefox.every((image) => image.role !== "small-promo-tile"));
});

test("the per-store listing JSON carries the form fields each store asks for", () => {
  const chrome = bundleListing(listing, "chrome").fields;
  for (const field of [
    "name",
    "shortDescription",
    "description",
    "category",
    "language",
    "singlePurpose",
    "remoteCode",
    "permissions",
    "dataDisclosures",
    "privacyPractices",
    "testInstructions",
    "images",
  ]) {
    assert.ok(field in chrome, `chrome.${field}`);
  }

  const edge = bundleListing(listing, "edge").fields;
  assert.equal(edge.descriptionIsUrlFree, true);
  assert.ok(edge.notesForCertification.length > 0);
  assert.ok(edge.logo && edge.smallPromo && edge.largePromo);

  const firefox = bundleListing(listing, "firefox").fields;
  assert.deepEqual(firefox.categories, ["search-tools"]);
  assert.equal(firefox.license.startsWith("MIT"), true);
  assert.equal(firefox.sourceCodeSubmission.required, false);
  assert.deepEqual(firefox.dataCollection.required, ["authenticationInfo", "searchTerms", "websiteContent"]);
});

test("checklists name the store-specific steps", () => {
  assert.match(checklistLines(listing, "edge"), /contains no URLs/);
  assert.match(checklistLines(listing, "firefox"), /web-ext sign --channel=listed/);
  assert.match(checklistLines(listing, "chrome"), /Chrome Web Store/);
});

test("the generated markdown includes every description and the version", () => {
  const markdown = renderListingMarkdown(listing);
  assert.match(markdown, new RegExp(`Version ${listing.version.replaceAll(".", "\\.")}`));
  assert.ok(markdown.includes(listing.stores.chrome.description));
  assert.ok(markdown.includes(listing.stores.edge.description));
  assert.ok(markdown.includes(listing.stores.firefox.description));
  assert.match(markdown, /search@searchxxt/);
});
