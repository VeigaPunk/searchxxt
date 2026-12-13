// Store listing source of truth.
//
// `store/listing.json` is the only place listing copy is edited. This module
// reads it, validates every field against the current store limits, and renders
// two kinds of output:
//
//   - `store/listing.md`, the human-readable submission kit, via
//     `node tools/store-listing.mjs --write` (and `--check` in release/CI);
//   - the per-store `listing.json` and `CHECKLIST.md` placed in
//     `dist/submission/<store>/` by tools/package.mjs.
//
// Limits and their sources are recorded in store/REQUIREMENTS.md.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const LISTING_FILE = path.join(ROOT, "store", "listing.json");
export const LISTING_MARKDOWN = path.join(ROOT, "store", "listing.md");
export const STORE_NAMES = ["chrome", "edge", "firefox", "safari"];

export const STORE_LABELS = {
  chrome: "Chrome Web Store",
  edge: "Microsoft Edge Add-ons",
  firefox: "Firefox AMO",
  safari: "Apple App Store (Safari, macOS and iOS)",
};

/**
 * Text, image and package limits per store.
 *
 * Chrome: name and short description limits come from the manifest reference
 * (75 and 132); images from developer.chrome.com/docs/webstore/images; package
 * from the publishing guide ("Zip files larger than 2GB will be rejected"). The
 * dashboard's detailed-description field has no published character limit, so
 * 16,000 is a warning threshold, not a hard failure.
 *
 * Edge: description 250–10,000 characters, logo 1:1 with 300 recommended and 128
 * minimum, small tile 440x280, large tile 1400x560, at most 6 screenshots at
 * 640x480 or 1280x800, search terms at most 7 terms / 30 characters each / 21
 * words total. Partner Center rejects bare URLs in the description (observed on
 * the 0.1.0 submission), so we enforce a URL-free Edge description.
 *
 * Firefox: summary 250 characters, description 15,000 (addons-server field),
 * upload at most 200 MB; icons 48 and 96 recommended by MDN.
 *
 * Safari (App Store Connect help, "App information" and "Platform version
 * information"): name 2–30 characters, subtitle 30, promotional text 170,
 * description 4,000, keywords 100 bytes, review notes 4,000 bytes. Screenshots
 * ("Screenshot specifications"): 1–10 per device class, no alpha channel;
 * iPhone with Dynamic Island (medium display) and iPad 13-inch are the required
 * iOS sizes, Mac takes one of four 16:10 sizes.
 */
export const STORE_LIMITS = {
  chrome: {
    name: 75,
    shortDescription: 132,
    description: { max: 16_000 },
    singlePurpose: 1_000,
    justification: 1_000,
    remoteCodeJustification: 1_000,
    privacyUrl: 2_048,
    testInstructions: { username: 100, password: 100, additional: 500 },
    screenshots: { min: 1, max: 5, sizes: [[1280, 800], [640, 400]] },
    icon: { width: 128, height: 128 },
    smallTile: { width: 440, height: 280 },
    marquee: { width: 1400, height: 560 },
    packageBytes: 2 * 1024 ** 3,
  },
  edge: {
    name: 45,
    description: { min: 250, max: 10_000 },
    screenshots: { min: 0, max: 6, sizes: [[1280, 800], [640, 480]] },
    logo: { width: 300, height: 300, minWidth: 128, minHeight: 128 },
    smallTile: { width: 440, height: 280 },
    largeTile: { width: 1400, height: 560 },
    searchTerms: { maxTerms: 7, maxCharacters: 30, maxWords: 21 },
    reviewerNotes: 2_000,
    // No documented package cap; Partner Center's UI has been observed to fail
    // well below 100 MB, so the validator warns rather than fails above this.
    packageWarnBytes: 100 * 1024 ** 2,
    urlFreeDescription: true,
  },
  firefox: {
    name: 50,
    summary: 250,
    description: 15_000,
    reviewerNotes: 3_000,
    slug: 30,
    screenshots: { min: 0, max: null, sizes: [[1280, 800], [640, 400]] },
    icon: { width: 128, height: 128 },
    recommendedIcons: [48, 96],
    packageBytes: 200 * 1024 ** 2,
    dataCollectionCategories: [
      "authenticationInfo",
      "bookmarksInfo",
      "browsingActivity",
      "financialAndPaymentInfo",
      "healthInfo",
      "locationInfo",
      "personalCommunications",
      "personallyIdentifyingInfo",
      "searchTerms",
      "websiteActivity",
      "websiteContent",
      "none",
    ],
  },
  safari: {
    name: { min: 2, max: 30 },
    subtitle: 30,
    promotionalText: 170,
    description: 4_000,
    keywordsBytes: 100,
    reviewNotesBytes: 4_000,
    screenshots: {
      perDevice: { min: 1, max: 10 },
      opaque: true,
      devices: {
        iphone: { label: "iPhone 6.3-inch (Dynamic Island, medium display)", sizes: [[1206, 2622], [2622, 1206], [1179, 2556], [2556, 1179]] },
        ipad: { label: "iPad 13-inch", sizes: [[2064, 2752], [2752, 2064], [2048, 2732], [2732, 2048]] },
        mac: { label: "Mac (16:10)", sizes: [[1280, 800], [1440, 900], [2560, 1600], [2880, 1800]] },
      },
    },
  },
};

/** The screenshots one store takes: its own set when it has one, else the shared set. */
export function screenshotsFor(listing, store) {
  return listing.stores?.[store]?.screenshots ?? listing.screenshots ?? [];
}

/** The nine data categories in the Chrome Web Store privacy form. */
export const CHROME_DATA_CATEGORIES = [
  "Personally identifiable information",
  "Health information",
  "Financial and payment information",
  "Authentication information",
  "Personal communications",
  "Location",
  "Web history",
  "User activity",
  "Website content",
];

/** Regex for anything that looks like a bare URL or domain, for Edge's rule. */
export const URL_PATTERN =
  /(?:https?:\/\/|www\.|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:com|org|net|ai|dev|io|app|co|uk|de|fr|es|it|nl|se|no|fi|dk|pl|br|jp|cn|ru|xyz|me|info|biz)\b)/i;

export function loadListing(file = LISTING_FILE) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Human-readable field lengths, used by tests and the markdown renderer. */
export function textLengths(listing) {
  return {
    name: listing.name.length,
    chromeShort: listing.stores.chrome.shortDescription.length,
    edgeShort: listing.stores.edge.shortDescription.length,
    firefoxSummary: listing.stores.firefox.shortDescription.length,
    chromeDescription: listing.stores.chrome.description.length,
    edgeDescription: listing.stores.edge.description.length,
    firefoxDescription: listing.stores.firefox.description.length,
    safariSubtitle: listing.stores.safari.subtitle.length,
    safariPromotionalText: listing.stores.safari.promotionalText.length,
    safariDescription: listing.stores.safari.description.length,
    safariKeywordsBytes: Buffer.byteLength(listing.stores.safari.keywords, "utf8"),
    safariReviewNotesBytes: Buffer.byteLength(listing.stores.safari.reviewerNotes.join("\n"), "utf8"),
  };
}

/**
 * Checks the listing copy against the store limits and internal consistency.
 *
 * @param {object} listing
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateListing(listing) {
  const errors = [];
  const warnings = [];
  const limit = STORE_LIMITS;

  if (listing.schemaVersion !== 1) errors.push("listing: schemaVersion must be 1");
  if (listing.singlePurpose.length > limit.chrome.singlePurpose) {
    errors.push(`listing: single purpose is ${listing.singlePurpose.length}/${limit.chrome.singlePurpose}`);
  }
  if (listing.remoteCode.length > limit.chrome.remoteCodeJustification) {
    errors.push(`listing: remote-code answer is ${listing.remoteCode.length}/${limit.chrome.remoteCodeJustification}`);
  }
  if (listing.urls.privacy.length > limit.chrome.privacyUrl) {
    errors.push(`listing: privacy URL is longer than ${limit.chrome.privacyUrl}`);
  }
  for (const entry of listing.permissions ?? []) {
    if (entry.justification.length > limit.chrome.justification) {
      errors.push(`listing: justification for ${entry.permission} is longer than ${limit.chrome.justification}`);
    }
  }
  if (!/^\d+\.\d+\.\d+$/.test(listing.version ?? "")) errors.push(`listing: invalid version ${listing.version}`);
  if (!listing.name || listing.name.length > limit.chrome.name) {
    errors.push(`listing: name is longer than ${limit.chrome.name} characters`);
  }
  if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(listing.languageCode ?? "")) {
    errors.push(`listing: invalid languageCode ${listing.languageCode}`);
  }

  for (const store of STORE_NAMES) {
    const copy = listing.stores?.[store];
    if (!copy) {
      errors.push(`listing: missing stores.${store}`);
      continue;
    }
    const nameLimit = limit[store].name.max ?? limit[store].name;
    if (!copy.name || copy.name.length > nameLimit || copy.name.length < (limit[store].name.min ?? 1)) {
      errors.push(`listing: stores.${store}.name is longer than ${nameLimit} characters`);
    }
    if (copy.name !== listing.name) {
      errors.push(`listing: stores.${store}.name must match the top-level name`);
    }
    if (!copy.category) errors.push(`listing: stores.${store}.category is empty`);
    if (!copy.language) errors.push(`listing: stores.${store}.language is empty`);
  }

  const chrome = listing.stores?.chrome;
  if (chrome) {
    checkLength(errors, "chrome short description", chrome.shortDescription, limit.chrome.shortDescription);
    const instructions = chrome.testInstructions;
    if (!instructions || typeof instructions.additional !== "string") {
      errors.push("listing: chrome test instructions are missing");
    } else {
      for (const field of ["username", "password", "additional"]) {
        const value = instructions[field] ?? "";
        if (value.length > limit.chrome.testInstructions[field]) {
          errors.push(`listing: chrome test ${field} is longer than ${limit.chrome.testInstructions[field]}`);
        }
      }
    }
    if (chrome.description.length > limit.chrome.description.max) {
      errors.push(`listing: chrome description is ${chrome.description.length}/${limit.chrome.description.max}`);
    }
  }

  const edge = listing.stores?.edge;
  if (edge) {
    const { min, max } = limit.edge.description;
    if (edge.description.length < min || edge.description.length > max) {
      errors.push(`listing: edge description is ${edge.description.length}, must be ${min}..${max}`);
    }
    if (URL_PATTERN.test(edge.description)) {
      errors.push("listing: edge description contains a URL or domain; Partner Center rejects that");
    }
    if (URL_PATTERN.test(edge.shortDescription)) {
      errors.push("listing: edge short description contains a URL or domain");
    }
    const terms = listing.keywords ?? [];
    if (terms.length > limit.edge.searchTerms.maxTerms) {
      errors.push(`listing: ${terms.length} Edge search terms; maximum is ${limit.edge.searchTerms.maxTerms}`);
    }
    for (const term of terms) {
      if (term.length > limit.edge.searchTerms.maxCharacters) {
        errors.push(`listing: Edge search term "${term}" is longer than ${limit.edge.searchTerms.maxCharacters}`);
      }
    }
    const words = terms.join(" ").trim().split(/\s+/).filter(Boolean);
    if (words.length > limit.edge.searchTerms.maxWords) {
      errors.push(`listing: ${words.length} Edge search-term words; maximum is ${limit.edge.searchTerms.maxWords}`);
    }
    const edgeNotes = (edge.reviewerNotes ?? []).join("\n").length;
    if (edgeNotes > limit.edge.reviewerNotes) {
      errors.push(`listing: edge certification notes are ${edgeNotes}/${limit.edge.reviewerNotes} characters`);
    }
  }

  const firefox = listing.stores?.firefox;
  if (firefox) {
    checkLength(errors, "firefox summary", firefox.shortDescription, limit.firefox.summary);
    checkLength(errors, "firefox description", firefox.description, limit.firefox.description);
    const declared = firefox.dataCollection?.required ?? [];
    if (declared.length === 0) errors.push("listing: firefox.dataCollection.required is empty");
    for (const category of declared) {
      if (!limit.firefox.dataCollectionCategories.includes(category)) {
        errors.push(`listing: unknown AMO data collection category "${category}"`);
      }
    }
    if (declared.includes("none") && declared.length > 1) {
      errors.push('listing: AMO data collection "none" cannot be combined with other categories');
    }
    if ((firefox.reviewerNotes ?? []).length === 0) errors.push("listing: firefox reviewer notes are empty");
    const notesLength = (firefox.reviewerNotes ?? []).join("\n").length;
    if (notesLength > limit.firefox.reviewerNotes) {
      errors.push(`listing: firefox reviewer notes are ${notesLength}/${limit.firefox.reviewerNotes} characters`);
    }
    if (!firefox.license) errors.push("listing: firefox license is empty");
    if (URL_PATTERN.test(firefox.shortDescription)) {
      errors.push("listing: firefox summary contains a URL or domain; AMO rejects that");
    }
    if (firefox.slug && firefox.slug.length > limit.firefox.slug) {
      errors.push(`listing: firefox slug is longer than ${limit.firefox.slug} characters`);
    }
    const categories = firefox.amoCategories ?? [];
    if (categories.length === 0 || categories.length > 3) {
      errors.push("listing: firefox.amoCategories must contain 1..3 category slugs");
    }
  }

  const safari = listing.stores?.safari;
  if (safari) {
    const rule = limit.safari;
    checkLength(errors, "safari subtitle", safari.subtitle, rule.subtitle);
    checkLength(errors, "safari promotional text", safari.promotionalText, rule.promotionalText);
    checkLength(errors, "safari description", safari.description, rule.description);
    checkLength(errors, "safari keywords", safari.keywords, Number.POSITIVE_INFINITY);
    const keywordBytes = Buffer.byteLength(safari.keywords ?? "", "utf8");
    if (keywordBytes > rule.keywordsBytes) {
      errors.push(`listing: safari keywords are ${keywordBytes}/${rule.keywordsBytes} bytes`);
    }
    for (const keyword of (safari.keywords ?? "").split(",")) {
      if (keyword.trim().length <= 2) errors.push(`listing: safari keyword "${keyword}" must be longer than two characters`);
    }
    const notesBytes = Buffer.byteLength((safari.reviewerNotes ?? []).join("\n"), "utf8");
    if (notesBytes > rule.reviewNotesBytes) {
      errors.push(`listing: safari review notes are ${notesBytes}/${rule.reviewNotesBytes} bytes`);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9-]+$/.test(safari.bundleId ?? "")) {
      errors.push(`listing: safari bundleId must be reverse-DNS, got ${safari.bundleId}`);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(safari.sku ?? "")) {
      errors.push(`listing: safari sku may hold letters, digits, hyphens, periods and underscores, not leading`);
    }
    if (!/^\d{4} \S/.test(safari.copyright ?? "")) {
      errors.push('listing: safari copyright must be "<year> <owner>"');
    }
    if (typeof safari.privacy?.collectsData !== "boolean") {
      errors.push("listing: safari.privacy.collectsData must be answered");
    }
  }

  for (const store of STORE_NAMES) {
    const notes = listing.stores?.[store]?.reviewerNotes;
    if (!Array.isArray(notes) || notes.length === 0) errors.push(`listing: stores.${store} reviewer notes are empty`);
  }

  for (const store of STORE_NAMES) {
    const screenshots = screenshotsFor(listing, store);
    const rule = limit[store].screenshots;
    if (rule.devices) {
      for (const [device, spec] of Object.entries(rule.devices)) {
        const shots = screenshots.filter((shot) => shot.device === device);
        if (shots.length < rule.perDevice.min || shots.length > rule.perDevice.max) {
          errors.push(
            `listing: ${store} needs ${rule.perDevice.min}..${rule.perDevice.max} ${spec.label} screenshots (have ${shots.length})`,
          );
        }
        for (const shot of shots) {
          if (!spec.sizes.some(([width, height]) => shot.width === width && shot.height === height)) {
            errors.push(`listing: ${store} does not accept a ${shot.width}x${shot.height} ${spec.label} screenshot (${shot.file})`);
          }
        }
      }
      for (const shot of screenshots) {
        if (!rule.devices[shot.device]) errors.push(`listing: ${store} screenshot ${shot.file} has unknown device "${shot.device}"`);
      }
      continue;
    }
    if (screenshots.length < rule.min) {
      errors.push(`listing: ${store} needs at least ${rule.min} screenshot(s)`);
    }
    if (rule.max !== null && screenshots.length > rule.max) {
      errors.push(`listing: ${store} accepts at most ${rule.max} screenshots (have ${screenshots.length})`);
    }
    for (const shot of screenshots) {
      const allowed = rule.sizes.some(([width, height]) => shot.width === width && shot.height === height);
      if (!allowed) {
        errors.push(`listing: ${store} does not accept a ${shot.width}x${shot.height} screenshot (${shot.file})`);
      }
    }
  }

  const requiredUrls = ["homepage", "support", "privacy", "repository", "license"];
  for (const key of requiredUrls) {
    const value = listing.urls?.[key];
    if (typeof value !== "string" || !value.startsWith("https://")) {
      errors.push(`listing: urls.${key} must be an https URL`);
    }
  }

  const transmitted = (listing.dataDisclosures ?? []).filter((entry) => entry.transmitted);
  if (transmitted.length === 0) errors.push("listing: no transmitted data disclosures");
  for (const entry of listing.dataDisclosures ?? []) {
    if (entry.transmitted && !entry.purpose) errors.push(`listing: data disclosure "${entry.category}" has no purpose`);
    if (typeof entry.transmitted !== "boolean") errors.push(`listing: data disclosure "${entry.category}" has no boolean`);
  }

  return { errors, warnings };
}

function checkLength(errors, label, value, max) {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`listing: ${label} is empty`);
    return;
  }
  if (value.length > max) errors.push(`listing: ${label} is ${value.length}/${max} characters`);
}

/** The images one store takes, in upload order, with their roles. */
export function storeImages(listing, store) {
  const screenshots = screenshotsFor(listing, store).map((shot, index) => ({
    role: shot.device ? `screenshot-${shot.device}-${index + 1}` : `screenshot-${index + 1}`,
    caption: shot.caption,
    source: shot.file,
    name: path.basename(shot.file),
    width: shot.width,
    height: shot.height,
    ...(shot.device ? { device: shot.device } : {}),
  }));
  if (store === "safari") return screenshots;
  if (store === "chrome") {
    return [
      { role: "store-icon", source: listing.assets.icon128, name: "icon-128.png", width: 128, height: 128 },
      ...screenshots,
      { role: "small-promo-tile", source: listing.promo.smallTile, name: path.basename(listing.promo.smallTile), width: 440, height: 280 },
      { role: "marquee", source: listing.promo.marquee, name: path.basename(listing.promo.marquee), width: 1400, height: 560 },
    ];
  }
  if (store === "edge") {
    return [
      { role: "store-logo", source: listing.promo.edgeLogo, name: "edge-logo-300x300.png", width: 300, height: 300 },
      { role: "store-icon-128", source: listing.assets.manifestIcon128, name: "icon-128.png", width: 128, height: 128 },
      ...screenshots,
      { role: "small-promo-tile", source: listing.promo.smallTile, name: path.basename(listing.promo.smallTile), width: 440, height: 280 },
      { role: "large-promo-tile", source: listing.promo.marquee, name: path.basename(listing.promo.marquee), width: 1400, height: 560 },
    ];
  }
  return [
    { role: "icon-128", source: listing.assets.manifestIcon128, name: "icon-128.png", width: 128, height: 128 },
    ...screenshots,
  ];
}

/**
 * Everything a store's listing form asks for, as one JSON object.
 *
 * @param {object} listing
 * @param {"chrome"|"edge"|"firefox"} store
 */
export function bundleListing(listing, store) {
  const copy = listing.stores[store];
  const permissions = (listing.permissions ?? []).filter((entry) => entry.appliesTo.includes(store));
  if (store === "safari") return safariBundle(listing, permissions);
  const fields = {
    name: copy.name,
    // Chrome and Edge take the short description from the package manifest.
    shortDescription: copy.shortDescription,
    description: copy.description,
    category: copy.category,
    language: copy.language,
    languageCode: listing.languageCode,
    homepageUrl: listing.urls.homepage,
    supportUrl: listing.urls.support,
    privacyPolicyUrl: listing.urls.privacy,
    singlePurpose: listing.singlePurpose,
    remoteCode: listing.remoteCode,
    permissions: permissions.map(({ permission, type, justification }) => ({ permission, type, justification })),
    dataDisclosures:
      store === "chrome" || store === "edge"
        ? listing.dataDisclosures.filter((entry) => CHROME_DATA_CATEGORIES.includes(entry.category))
        : listing.dataDisclosures,
    privacyStatements: listing.privacyStatements,
    reviewerNotes: copy.reviewerNotes,
    images: storeImages(listing, store),
  };

  if (store === "chrome") {
    fields.privacyPractices = {
      singlePurpose: listing.singlePurpose,
      remoteCode: "No, the extension does not use remote code.",
      dataUsage: listing.dataDisclosures,
      certifications: listing.privacyStatements,
    };
    fields.testInstructions = listing.stores.chrome.testInstructions;
    fields.readOnlyFromManifest = ["name", "shortDescription"];
  }
  if (store === "edge") {
    fields.logo = { width: 300, height: 300, file: "images/edge-logo-300x300.png" };
    fields.smallPromo = { width: 440, height: 280, file: "images/small-tile-440x280.png" };
    fields.largePromo = { width: 1400, height: 560, file: "images/marquee-1400x560.png" };
    fields.notesForCertification = copy.reviewerNotes;
    fields.searchTerms = listing.keywords;
    fields.descriptionIsUrlFree = true;
    fields.readOnlyFromManifest = ["name", "shortDescription"];
  }
  if (store === "firefox") {
    fields.summary = copy.shortDescription;
    fields.slug = copy.slug;
    fields.categories = copy.amoCategories;
    fields.license = `${listing.license.name}, ${listing.license.copyright}`;
    fields.dataCollection = copy.dataCollection;
    fields.tags = listing.keywords;
    fields.sourceCodeSubmission = {
      required: false,
      reason:
        "The shipped JavaScript is readable, unbundled ES modules; no minifier, bundler or template engine produces files in the package, so AMO does not require a source archive.",
    };
    fields.signing =
      "web-ext sign --channel=listed, or upload the zip in the AMO developer hub; AMO returns the signed XPI.";
  }

  return {
    store,
    storeLabel: STORE_LABELS[store],
    generator: "tools/package.mjs",
    version: listing.version,
    package: `${store}.zip`,
    fields,
  };
}

/**
 * The App Store Connect form fields for the Safari app. Apple's web packager
 * turns `safari.zip` into the macOS and iOS apps; everything else here is typed
 * into App Store Connect.
 */
function safariBundle(listing, permissions) {
  const copy = listing.stores.safari;
  return {
    store: "safari",
    storeLabel: STORE_LABELS.safari,
    generator: "tools/package.mjs",
    version: listing.version,
    package: "safari.zip",
    fields: {
      platforms: copy.platforms,
      name: copy.name,
      subtitle: copy.subtitle,
      promotionalText: copy.promotionalText,
      description: copy.description,
      keywords: copy.keywords,
      primaryCategory: copy.category,
      secondaryCategory: copy.secondaryCategory,
      language: copy.language,
      languageCode: listing.languageCode,
      bundleId: copy.bundleId,
      sku: copy.sku,
      copyright: copy.copyright,
      supportUrl: listing.urls.support,
      marketingUrl: listing.urls.homepage,
      privacyPolicyUrl: listing.urls.privacy,
      privacy: copy.privacy,
      ageRating: copy.ageRating,
      exportCompliance: copy.exportCompliance,
      contentRights: copy.contentRights,
      price: copy.price,
      reviewNotes: copy.reviewerNotes.join("\n\n"),
      signInRequired: false,
      permissions: permissions.map(({ permission, type, justification }) => ({ permission, type, justification })),
      images: storeImages(listing, "safari"),
    },
  };
}

/** Per-store submission steps, rendered into CHECKLIST.md. */
export function checklistLines(listing, store) {
  const copy = listing.stores[store];
  const base = [
    `# ${STORE_LABELS[store]} submission checklist — Search ${listing.version}`,
    "",
    `Generated from \`store/listing.json\` by \`tools/package.mjs\` on ${listing.updated}.`,
    "",
    "## Files in this bundle",
    "",
    `- \`${store}.zip\` — the package to upload (version ${listing.version}, reproducible).`,
    "- `listing.json` — every form field for this store, ready to copy.",
    "- `images/` — the listing artwork in the sizes this store accepts.",
    ...(store === "firefox"
      ? ["- `amo-metadata.json` — summary, categories and license for `web-ext sign`."]
      : []),
    "- `CHECKLIST.md` — this file.",
    "",
  ];
  const common = [
    "## Before you submit",
    "",
    `- [ ] \`npm run release\` is green and the validator passed for \`${store}.zip\`.`,
    `- [ ] The package version is ${listing.version} and is higher than the version already uploaded.`,
    "- [ ] The privacy policy URL is public and resolves.",
    "- [ ] The screenshots show the current UI and contain no credentials.",
    "",
  ];
  // Each store's steps read only that store's copy, so they are built on demand.
  const steps = {
    chrome: () => [
      "## Chrome Web Store",
      "",
      "1. Open the Chrome Web Store Developer Dashboard and select the item.",
      `2. Upload \`${store}.zip\` on the Package tab; wait for the version ${listing.version} upload to finish.`,
      "3. Store listing tab: paste the name, short description and detailed description from `listing.json`; pick category and language.",
      "4. Graphic assets: upload `images/icon-128.png` as the store icon, all screenshots, the small promo tile and the marquee.",
      "5. Privacy practices: single purpose, every permission justification, the remote-code answer and the data disclosures from `listing.json`.",
      "6. Save the draft, then Submit for review. The API publish path is `node tools/publish.mjs --store chrome --no-dry-run`.",
      "",
      `Description length: ${copy.description.length} characters (no published dashboard cap). Screenshots: ${listing.screenshots.length} of 5.`,
    ],
    edge: () => [
      "## Microsoft Edge Add-ons",
      "",
      "1. Open Partner Center → Microsoft Edge → the extension (product bb0d37df-3552-465d-853e-1730900ba5c6).",
      `2. Packages: upload \`${store}.zip\`; wait for validation of version ${listing.version}.`,
      "3. Store listings → English: paste the description from `listing.json`. It deliberately contains no URLs or bare domains; do not add links to it.",
      "4. Upload the 300x300 logo, the screenshots, the 440x280 small tile and the 1400x560 large tile from `images/`.",
      "5. Properties: category and the Website/Support URLs from `listing.json`.",
      "6. Privacy: single purpose, permission justifications, remote code = No, data usage disclosures, privacy policy URL.",
      "7. Submit your extension → Notes for certification from `listing.json`.",
      "8. Publish with `node tools/publish.mjs --store edge --no-dry-run` after the pack is validated.",
      "",
      `Description length: ${copy.description.length} (Edge requires 250–10,000). Short description is read from the manifest: ${copy.shortDescription.length}/132 characters.`,
    ],
    firefox: () => [
      "## Firefox AMO",
      "",
      "1. Open the AMO developer hub → Submit a New Add-on (or the existing add-on → New version).",
      `2. Upload \`${store}.zip\`; AMO validates the manifest, the gecko id \`search@searchxxt\` and the data-collection declaration.`,
      "3. Listing: paste the summary (250-character field), the description, the category and the license from `listing.json`.",
      "4. Upload the screenshots from `images/`. AMO displays 1280x800 at full size; the icon comes from the manifest.",
      "5. Notes to reviewer: paste `reviewerNotes` from `listing.json`.",
      "6. Data collection: declare authentication information, search terms and website content, matching the manifest. Do not declare none.",
      "7. Source code: not required. The shipped JavaScript is readable and unbundled; there is no build step, minifier or bundler in the package.",
      "8. Submit for review. Signing: `node tools/publish.mjs --store firefox --no-dry-run` runs `web-ext sign --channel=listed`.",
      "",
      `Summary: ${copy.shortDescription.length}/250 characters. Description: ${copy.description.length}/15,000.`,
    ],
    safari: () => [
      "## Apple App Store (Safari web extension, macOS and iOS)",
      "",
      "Needs an active Apple Developer Program membership; packaging uses that membership's Xcode Cloud hours.",
      "",
      `1. App Store Connect → Apps → + → New App: platforms ${copy.platforms.join(" and ")}, name, primary language, bundle ID \`${copy.bundleId}\`, SKU \`${copy.sku}\`.`,
      `2. Users and Access → Xcode Cloud → Safari Web Extension Packager → Upload \`${store}.zip\`; wait for the macOS and iOS builds and read any reported exceptions.`,
      "3. TestFlight: install each build on a Mac and an iPhone, enable the extension in Safari settings, and ask one question with a real key.",
      "4. App Information: subtitle, primary and secondary category, content rights, age rating questionnaire (answers in `listing.json`).",
      "5. App Privacy: privacy policy URL, then the data-collection answer in `listing.json` → `privacy`.",
      "6. Each platform's version page: screenshots from `images/` for its device class, promotional text, description, keywords, support and marketing URLs, copyright, review notes; choose the packaged build.",
      "7. Export compliance for the build: the answers in `listing.json` → `exportCompliance`.",
      "8. Pricing and Availability: Free, then Add for Review → Submit.",
      "",
      `Subtitle ${copy.subtitle.length}/30, promotional text ${copy.promotionalText.length}/170, description ${copy.description.length}/4,000, keywords ${Buffer.byteLength(copy.keywords, "utf8")}/100 bytes.`,
    ],
  }[store]();
  return [...base, ...common, ...steps, ""].join("\n");
}

/** Renders store/listing.md from listing.json. */
export function renderListingMarkdown(listing) {
  const lengths = textLengths(listing);
  const permissionRows = (listing.permissions ?? [])
    .map((entry) => `| \`${entry.permission}\` | ${entry.type} | ${entry.appliesTo.join(", ")} | ${entry.justification} |`)
    .join("\n");
  const disclosureRows = (listing.dataDisclosures ?? [])
    .map(
      (entry) =>
        `| ${entry.category} | ${entry.transmitted ? "Yes" : "No"} | ${entry.purpose ?? "—"} | ${entry.details} |`,
    )
    .join("\n");
  const assetRows = [
    ...(listing.screenshots ?? []).map(
      (shot) => `| Screenshot | \`${shot.file}\` | ${shot.width} × ${shot.height} | Chrome, Edge, AMO | ${shot.caption} |`,
    ),
    `| Small promo tile | \`${listing.promo.smallTile}\` | 440 × 280 | Chrome, Edge | Promo tile |`,
    `| Marquee / large tile | \`${listing.promo.marquee}\` | 1400 × 560 | Chrome, Edge | Marquee |`,
    `| Edge logo | \`${listing.promo.edgeLogo}\` | 300 × 300 | Edge | Extension logo |`,
    `| Chrome store icon | \`${listing.assets.icon128}\` | 128 × 128 | Chrome | 96 px artwork inside 16 px transparent padding, per Chrome guidance |`,
    `| Edge / AMO icon | \`${listing.assets.manifestIcon128}\` | 128 × 128 | Edge, AMO | Full-bleed 128 px application icon |`,
    ...(listing.assets.manifestIcons ?? []).map(
      (icon) => `| Manifest icon | \`${icon.file}\` | ${icon.size} × ${icon.size} | Package | \`icons\` entry ${icon.size} |`,
    ),
  ].join("\n");

  return `# Store submission kit — Search

Version ${listing.version} · Last updated ${listing.updated} · Generated from \`store/listing.json\`.

Edit \`store/listing.json\` and run \`npm run listing\` to regenerate this file. \`npm run release\` fails if the two drift apart.

This file holds the listing copy and review answers for the Chrome Web Store, Microsoft Edge Add-ons, Firefox AMO and the Apple App Store (Safari on macOS and iOS).

Per-store ready-to-paste bundles are written by \`npm run release\` to \`dist/submission/{chrome,edge,firefox,safari}/\`: the package zip, a \`listing.json\` with every form field, the images that store takes, and a \`CHECKLIST.md\`. The current requirements and their sources are in [\`store/REQUIREMENTS.md\`](REQUIREMENTS.md).

## Listing name

\`${listing.name}\` — ${lengths.name} characters (limit 45 on Edge, 75 in the Chromium manifest, 50 on AMO, 30 on the App Store). Same name for every store.

## Summary / short description

Chrome and Edge read the short description from the package manifest \`description\` field; the Firefox build uses the same text for the browser UI. Firefox AMO has its own 250-character summary below.

> ${listing.stores.chrome.shortDescription}

${lengths.chromeShort} characters. Chrome and Edge limit: 132.

## Full description (Chrome Web Store)

Plain text, no HTML. Paste as-is. ${lengths.chromeDescription} characters.

\`\`\`text
${listing.stores.chrome.description}
\`\`\`

## Full description (Microsoft Edge Add-ons)

Partner Center's description field requires 250–10,000 characters and rejects bare URLs and domains. This version is ${lengths.edgeDescription} characters and contains no URL or domain.

\`\`\`text
${listing.stores.edge.description}
\`\`\`

## Category

| Store | Category |
| --- | --- |
| Chrome Web Store | ${listing.stores.chrome.category} |
| Microsoft Edge Add-ons | ${listing.stores.edge.category} |
| Firefox AMO | ${listing.stores.firefox.category} |

## Languages

${listing.language}.

## Single purpose statement

${listing.singlePurpose}

## Permission justifications

| Permission | Type | Stores | Justification |
| --- | --- | --- | --- |
${permissionRows}

${(listing.permissionNotes ?? []).map((note) => `- ${note}`).join("\n")}

Firefox note: the Firefox build declares \`sidebar_action\` instead of Chrome's \`sidePanel\` permission. \`sidebar_action\` is a manifest key, not a permission; it grants no additional data access.

## Remote code

${listing.remoteCode}

## Data usage disclosures

Use these answers for the Chrome Web Store privacy practices form, the Microsoft Edge Add-ons data disclosures, and the AMO data-collection declaration.

| Data category | Collected or transmitted? | Purpose | Details |
| --- | --- | --- | --- |
${disclosureRows}

Statements for the forms:

${(listing.privacyStatements ?? []).map((statement) => `- ${statement}`).join("\n")}

## Privacy policy URL

\`${listing.urls.privacy}\`

Public and reachable. Also used as the support and homepage values below.

## Support and homepage

| Field | Value |
| --- | --- |
| Homepage | \`${listing.urls.homepage}\` |
| Support / issues | \`${listing.urls.support}\` |
| Privacy policy | \`${listing.urls.privacy}\` |
| License | \`${listing.urls.license}\` |

## Images

Produced deterministically by \`npm run screenshots\` (\`node tools/capture-store.mjs\`), which drives the real extension in Chromium and writes \`store/screenshots/\` and \`store/promo/\`. Every file is checked against its exact pixel size by the capture script and again by the package validator.

| Role | Path | Pixels | Store | Caption / use |
| --- | --- | --- | --- | --- |
${assetRows}

Chrome's icon guidance: the 128 px store image should contain 96 px of artwork and 16 px of transparent padding per side. \`icons/icon128.png\` follows that and is the manifest's 128 px icon; \`store/icon-master-128.png\` is the full-bleed master used for the Edge and AMO icon upload and for deriving the smaller sizes.

## Firefox AMO extra fields

### Summary (limit 250 characters)

${listing.stores.firefox.shortDescription}

${lengths.firefoxSummary} characters.

### Description

Plain text, no HTML. ${lengths.firefoxDescription} characters (addons-server limit 15,000).

\`\`\`text
${listing.stores.firefox.description}
\`\`\`

### Category

${listing.stores.firefox.category} (\`${(listing.stores.firefox.amoCategories ?? []).join("`, `")}\`).

### License

${listing.stores.firefox.license}

### Reviewer notes

${(listing.stores.firefox.reviewerNotes ?? []).map((note) => `- ${note}`).join("\n")}

### Data collection declaration

For \`browser_specific_settings.gecko.data_collection_permissions.required\`:

${(listing.stores.firefox.dataCollection?.required ?? []).map((category) => `- \`${category}\``).join("\n")}

${(listing.stores.firefox.dataCollection?.notes ?? []).map((note) => `- ${note}`).join("\n")}

### Source code submission

Not required. The package contains readable, unbundled ES modules; no minifier, bundler or template engine produces the shipped files, so AMO does not need a source archive. If that ever changes, attach the source archive to the version.

### Signing and installation

1. Run \`npm run release\` to create \`dist/firefox.zip\` and \`dist/submission/firefox/\`.
2. Upload \`dist/submission/firefox/firefox.zip\` through the AMO developer hub, or run \`node tools/publish.mjs --store firefox --no-dry-run\`, which calls \`web-ext sign --channel=listed\`.
3. AMO signs the package. A permanent Firefox install requires the AMO-signed XPI; a temporary add-on loaded through \`about:debugging\` disappears when Firefox restarts.

## Apple App Store (Safari on macOS and iOS)

Apple's Safari Web Extension Packager in App Store Connect turns \`safari.zip\` into a macOS app and an iOS app (the iOS app also runs on iPadOS and visionOS). The Safari build has no side panel: the same page is the toolbar popup, and on iPhone and iPad, which have no context menu, the popup fills the ask bar with the page's current selection.

| Field | Value |
| --- | --- |
| Platforms | ${listing.stores.safari.platforms.join(", ")} |
| Name | ${listing.stores.safari.name} (${listing.stores.safari.name.length}/30) |
| Subtitle | ${listing.stores.safari.subtitle} (${lengths.safariSubtitle}/30) |
| Primary / secondary category | ${listing.stores.safari.category} / ${listing.stores.safari.secondaryCategory} |
| Bundle ID | \`${listing.stores.safari.bundleId}\` |
| SKU | \`${listing.stores.safari.sku}\` |
| Copyright | ${listing.stores.safari.copyright} |
| Price | ${listing.stores.safari.price} |
| Keywords | \`${listing.stores.safari.keywords}\` (${lengths.safariKeywordsBytes}/100 bytes) |

### Promotional text (${lengths.safariPromotionalText}/170)

${listing.stores.safari.promotionalText}

### Description (${lengths.safariDescription}/4,000)

\`\`\`text
${listing.stores.safari.description}
\`\`\`

### App Privacy

${listing.stores.safari.privacy.collectsData ? "Data is collected." : "Answer: **No, we do not collect data from this app.**"}

${listing.stores.safari.privacy.rationale.map((line) => `- ${line}`).join("\n")}

### Age rating

${listing.stores.safari.ageRating.notes.map((line) => `- ${line}`).join("\n")}

### Export compliance

${listing.stores.safari.exportCompliance.notes.map((line) => `- ${line}`).join("\n")}

### Review notes (${lengths.safariReviewNotesBytes}/4,000 bytes)

${listing.stores.safari.reviewerNotes.map((note) => `- ${note}`).join("\n")}

### Screenshots

Produced by \`node tools/e2e/safari-webkit.mjs --store\`, which renders the real Safari build in Playwright's WebKit at each device class's point size and scale; PNGs carry no alpha channel, as App Store Connect requires.

| Device class | Path | Pixels | Caption |
| --- | --- | --- | --- |
${screenshotsFor(listing, "safari").map((shot) => `| ${STORE_LIMITS.safari.screenshots.devices[shot.device].label} | \`${shot.file}\` | ${shot.width} × ${shot.height} | ${shot.caption} |`).join("\n")}

## Version

| Field | Value |
| --- | --- |
| Version | ${listing.version} |
| Last updated | ${listing.updated} |
| Manifest version | 3 |
| Minimum Chrome version | 116 |
| Firefox minimum | 140.0 (142.0 on Android, for data_collection_permissions) |
| Edge product ID | \`bb0d37df-3552-465d-853e-1730900ba5c6\` |
| Edge CRX ID | \`ecnoepcojiaihpanbmmhldiheondkbgk\` |

## Submission checklist

- [ ] \`npm test\`, \`npm run check\` and \`npm run release\` are green in the worktree.
- [ ] \`node tools/validate-packages.mjs\` passes, including \`web-ext lint\` for the Firefox package and the listing limits.
- [ ] \`PRIVACY.md\` and the repository are public, and the privacy policy URL resolves.
- [ ] \`dist/submission/{chrome,edge,firefox}/\` each contain the zip, \`listing.json\`, images and \`CHECKLIST.md\`.
- [ ] Chrome Web Store: name, short description, detailed description, category, language, icon, 3 screenshots, small tile, marquee, privacy practices, permission justifications, remote code = No, data disclosures.
- [ ] Microsoft Edge Add-ons: description with no URLs, category, logo 300×300, 3 screenshots, small and large promo tiles, search terms, privacy page, notes for certification.
- [ ] Firefox AMO: summary, description, category, MIT license, 3 screenshots, reviewer notes, data collection declaration (authentication information, search terms, website content), gecko id \`search@searchxxt\`.
- [ ] Version ${listing.version} is higher than every version already uploaded (Edge 0.1.0 is in review; it never shipped).
`;
}

/** Generates store/listing.md and checks the committed copy for drift. */
export function listingMarkdownState(listing = loadListing()) {
  const rendered = renderListingMarkdown(listing);
  const current = existsSync(LISTING_MARKDOWN) ? readFileSync(LISTING_MARKDOWN, "utf8") : null;
  return { rendered, current, inSync: current === rendered };
}

/** CLI: --write regenerates listing.md; --check fails when it drifted. */
function main(argv) {
  const listing = loadListing();
  const { errors, warnings } = validateListing(listing);
  for (const warning of warnings) console.warn(`warning: ${warning}`);
  if (errors.length > 0) {
    for (const error of errors) console.error(`error: ${error}`);
    process.exitCode = 1;
    return;
  }
  const state = listingMarkdownState(listing);
  if (argv.includes("--write")) {
    writeFileSync(LISTING_MARKDOWN, state.rendered);
    console.log(`wrote ${path.relative(ROOT, LISTING_MARKDOWN)} (${state.rendered.length} bytes)`);
  } else if (argv.includes("--check")) {
    if (!state.inSync) {
      console.error("store/listing.md is stale; run `npm run listing` and commit the result");
      process.exitCode = 1;
      return;
    }
    console.log("store/listing.md matches store/listing.json");
  } else {
    console.log(JSON.stringify({ lengths: textLengths(listing), errors, warnings }, null, 2));
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`store listing failed: ${error.message}`);
    process.exitCode = 1;
  }
}
