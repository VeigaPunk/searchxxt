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
import { encodePng, flattenPng, pngHasAlpha, readPng } from "../tools/png.mjs";
import { deflateSync } from "node:zlib";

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

test("App Store screenshots must cover iPhone, iPad and Mac at Apple's sizes", () => {
  const broken = structuredClone(listing);
  broken.stores.safari.screenshots = broken.stores.safari.screenshots.filter((shot) => shot.device !== "ipad");
  broken.stores.safari.screenshots[0].width = 1290;
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("iPad 13-inch screenshots (have 0)")), errors.join("\n"));
  assert.ok(errors.some((error) => error.includes("does not accept a 1290x2622")), errors.join("\n"));
});

test("App Store keywords are capped at 100 bytes and may not be two letters", () => {
  const broken = structuredClone(listing);
  broken.stores.safari.keywords = `${"citations,".repeat(10)}ab`;
  const { errors } = validateListing(broken);
  assert.ok(errors.some((error) => error.includes("safari keywords are 102/100 bytes")), errors.join("\n"));
  assert.ok(errors.some((error) => error.includes('safari keyword "ab"')), errors.join("\n"));
});

test("the App Store bundle carries the App Store Connect fields and only screenshots", () => {
  const safari = bundleListing(listing, "safari").fields;
  for (const field of ["name", "subtitle", "promotionalText", "description", "keywords", "bundleId", "sku", "copyright", "privacy", "ageRating", "exportCompliance", "reviewNotes"]) {
    assert.ok(safari[field] !== undefined && safari[field] !== "", `safari.${field}`);
  }
  assert.ok(safari.name.length <= 30 && safari.subtitle.length <= 30);
  assert.equal(safari.privacy.collectsData, false);
  assert.deepEqual(
    [...new Set(storeImages(listing, "safari").map((image) => image.device))].sort(),
    ["ipad", "iphone", "mac"],
  );
});

test("flattenPng removes the alpha channel App Store Connect rejects, keeping opaque pixels", () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 0, 255, 0]);
  const source = encodePng({ width: 2, height: 1, rgba });
  assert.equal(pngHasAlpha(source), true);
  const flat = flattenPng(source);
  assert.equal(pngHasAlpha(flat), false);
  assert.deepEqual([...readPng(flat).rgba], [255, 0, 0, 255, 255, 255, 255, 255]);
});

test("readPng decodes Paeth-filtered rows (the filter browsers' screenshots use)", () => {
  // 2x2 RGB image, both rows Paeth-filtered (type 4). Pixels:
  //   (10,20,30) (40,50,60)
  //   (70,80,90) (15,25,35)
  const pixels = [
    [10, 20, 30, 40, 50, 60],
    [70, 80, 90, 15, 25, 35],
  ];
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const rows = pixels.map((row, y) => {
    const filtered = row.map((value, x) => {
      const left = x >= 3 ? row[x - 3] : 0;
      const above = y > 0 ? pixels[y - 1][x] : 0;
      const aboveLeft = y > 0 && x >= 3 ? pixels[y - 1][x - 3] : 0;
      return (value - paeth(left, above, aboveLeft) + 256) & 0xff;
    });
    return Buffer.from([4, ...filtered]);
  });
  const crcless = (type, data) => {
    // readPng does not verify CRCs; a zero CRC keeps the fixture short.
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, "ascii");
    return Buffer.concat([header, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crcless("IHDR", ihdr),
    crcless("IDAT", deflateSync(Buffer.concat(rows))),
    crcless("IEND", Buffer.alloc(0)),
  ]);
  assert.deepEqual(
    [...readPng(png).rgba],
    [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 15, 25, 35, 255],
  );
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
