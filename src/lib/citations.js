// Port of ParallelCitations.kt: citation markers are inserted at the end of each
// annotation and numbered by first appearance in the answer text, so `[n]` always
// indexes `sources[n - 1]`.

const WHITESPACE = /^\s$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;

/**
 * Source for a page known only by its URL: the host without a leading "www.",
 * or the trimmed URL when it has no host.
 */
export function pageSource(url) {
  const trimmed = String(url ?? "").trim();
  let title = trimmed;
  try {
    const host = new URL(trimmed).hostname.trim();
    if (host) {
      const withoutWww = host.startsWith("www.") ? host.slice(4) : host;
      if (withoutWww) title = withoutWww;
    }
  } catch {
    // Not an absolute URL, so the URL itself is the title.
  }
  return { url: trimmed, title };
}

/**
 * Renders [text] with markers for [citations], followed by every still-uncited
 * entry of [readPages].
 *
 * @param {string} text
 * @param {Array<{url: string, title?: string|null, startIndex: number, endIndex: number}>} citations
 * @param {Array<{url: string, title: string}>} readPages
 * @returns {{ text: string, sources: Array<{url: string, title: string}> }}
 */
export function applyCitations(text, citations, readPages) {
  const sourceText = String(text ?? "");
  const characters = Array.from(sourceText);
  const codePointCount = characters.length;
  const citationList = Array.isArray(citations) ? citations : [];
  const pages = Array.isArray(readPages) ? readPages : [];

  const ordered = [];
  citationList.forEach((citation, order) => {
    if (!citation || typeof citation !== "object") return;
    const url = String(citation.url ?? "").trim();
    if (!url) return;
    const end = clampIndex(citation.endIndex, codePointCount);
    const start = clampIndex(citation.startIndex, end);
    const title = typeof citation.title === "string" ? citation.title.trim() : "";
    ordered.push({
      url,
      key: url.replace(/\/$/, ""),
      title: title || null,
      position: markerOffset(characters, end),
      start,
      order,
    });
  });
  ordered.sort(
    (left, right) =>
      left.position - right.position || left.start - right.start || left.order - right.order,
  );

  const firstTitles = new Map();
  for (const citation of ordered) {
    if (citation.title && !firstTitles.has(citation.key)) {
      firstTitles.set(citation.key, citation.title);
    }
  }

  const numberByKey = new Map();
  const numbersAt = new Map();
  const citedSources = [];
  for (const citation of ordered) {
    let number = numberByKey.get(citation.key);
    if (number === undefined) {
      number = citedSources.length + 1;
      numberByKey.set(citation.key, number);
      citedSources.push({
        url: citation.url,
        title: firstTitles.get(citation.key) ?? pageSource(citation.url).title,
      });
    }
    let numbers = numbersAt.get(citation.position);
    if (!numbers) {
      numbers = new Set();
      numbersAt.set(citation.position, numbers);
    }
    numbers.add(number);
  }

  const sources = citedSources.slice();
  const knownKeys = new Set(numberByKey.keys());
  for (const page of pages) {
    if (!page || typeof page !== "object") continue;
    const key = String(page.url ?? "")
      .trim()
      .replace(/\/$/, "");
    if (!knownKeys.has(key)) {
      knownKeys.add(key);
      sources.push(page);
    }
  }

  return { text: insertMarkers(sourceText, characters, numbersAt), sources };
}

/** Clamps a possibly negative, oversized or non-numeric index into `0..max`. */
function clampIndex(value, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(number)));
}

/**
 * Where a citation's marker goes: back over trailing whitespace, then forward
 * while both sides of the position are letters or digits, so a span ending
 * inside a word keeps its marker at the word's end.
 */
function markerOffset(characters, end) {
  let position = end;
  while (position > 0 && WHITESPACE.test(characters[position - 1])) position -= 1;
  while (
    position >= 1 &&
    position < characters.length &&
    LETTER_OR_DIGIT.test(characters[position - 1]) &&
    LETTER_OR_DIGIT.test(characters[position])
  ) {
    position += 1;
  }
  return position;
}

/** Inserts `[n]` markers, grouped in number order, at their code-point positions. */
function insertMarkers(text, characters, numbersAt) {
  if (characters.length === 0 || numbersAt.size === 0) return text;
  const positions = [...numbersAt.keys()].sort((left, right) => left - right);
  let result = "";
  let cursor = 0;
  for (const position of positions) {
    result += characters.slice(cursor, position).join("");
    const numbers = [...numbersAt.get(position)].sort((left, right) => left - right);
    for (const number of numbers) result += `[${number}]`;
    cursor = position;
  }
  result += characters.slice(cursor).join("");
  return result;
}
