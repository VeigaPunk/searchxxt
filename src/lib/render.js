// Answer rendering in two halves: `parseAnswer` turns the markdown subset into
// plain objects (testable under Node, no DOM), `renderAnswer` builds those objects
// with createElement and textContent only. No HTML string is ever parsed here.

import { presentSource, safeSourceUrl } from "./sources.js";

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const RULE = /^\s{0,3}-{3,}\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*\d+\.\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const DIVIDER_CELL = /^:?-{3,}:?$/;
// The app's marker (Citations.kt): one to three digits, optionally grouped as `[1, 2]`.
const CITATION = /\[\s*(\d{1,3}(?:\s*,\s*\d{1,3})*)\s*\]/y;
const WORD_CHAR = /[A-Za-z0-9_]/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Parses the answer markdown subset into block objects.
 *
 * A citation marker is `[n]` or `[n, m]` with one to three digits per number (`[2024]` is
 * text), outside code and not a link label. Numbers that cite existing sources are citations
 * wherever the marker sits, glued to a word or not. A marker glued to a letter or digit
 * whose numbers have no source (`arr[3]`) is text, except while streaming, when its source
 * may still be on its way. Otherwise what happens depends on `options.citations`:
 * - "text" (default): numbers within 1..sourceCount become citations; any other marker
 *   stays literal text.
 * - "pending" (a streaming answer): numbers within range become citations, numbers beyond
 *   it become `pending` citations, drawn in place until their sources arrive.
 * - "drop" (a finished answer, the app's rule): numbers beyond the range are removed, with
 *   the space in front of them; a removed marker that opens the text takes the space after it.
 *
 * @param {string} markdown
 * @param {number} sourceCount
 * @param {{ citations?: "text" | "pending" | "drop" }} [options]
 * @returns {Array<object>}
 */
export function parseAnswer(markdown, sourceCount, options) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const mode = options?.citations;
  const cite = {
    max: Number.isFinite(sourceCount) && sourceCount > 0 ? Math.floor(sourceCount) : 0,
    mode: mode === "pending" || mode === "drop" ? mode : "text",
  };
  const lines = text.split("\n");
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const length = fence[1].length;
      const code = [];
      index += 1;
      while (index < lines.length) {
        const close = FENCE_CLOSE.exec(lines[index]);
        if (close && close[1][0] === marker && close[1].length >= length) {
          index += 1;
          break;
        }
        code.push(lines[index]);
        index += 1;
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        inline: parseInline(heading[2].trim(), cite),
      });
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && tableDivider(lines[index + 1])) {
      const header = splitRow(line);
      const rows = [];
      index += 2;
      while (index < lines.length) {
        const row = lines[index];
        if (!row.trim() || !row.includes("|")) break;
        rows.push(fitRow(splitRow(row), header.length));
        index += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const parts = [];
      while (index < lines.length) {
        const quoted = QUOTE.exec(lines[index]);
        if (!quoted) break;
        if (quoted[1].trim()) parts.push(quoted[1].trim());
        index += 1;
      }
      blocks.push({ type: "quote", inline: parseInline(parts.join(" "), cite) });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const itemPattern = isOrdered ? ORDERED : BULLET;
      const items = [];
      while (index < lines.length) {
        const item = itemPattern.exec(lines[index]);
        if (!item) break;
        items.push(parseInline(item[1].trim(), cite));
        index += 1;
      }
      blocks.push({ type: "list", ordered: isOrdered, items });
      continue;
    }

    const parts = [];
    while (index < lines.length && !startsBlock(lines, index)) {
      parts.push(lines[index].trim());
      index += 1;
    }
    blocks.push({ type: "paragraph", inline: parseInline(parts.join(" "), cite) });
  }

  return blocks;
}

/** The keys of the blocks each container shows, so a re-render touches only what changed. */
const shownBlocks = new WeakMap();

/**
 * Builds [container]'s children from [markdown]. Blocks that did not change since the last
 * call on this container stay in place, so a streaming answer only replaces its growing
 * tail: links stay clickable, text stays selectable and focus stays put. Every link opens
 * in a new tab without a referrer.
 *
 * @param {Element} container
 * @param {string} markdown
 * @param {Array<object>} sources only the count matters here; they feed the citation range
 * @param {{ onCitation?: (number: number) => void, citations?: "text" | "pending" | "drop" }} [options]
 */
export function renderAnswer(container, markdown, sources, options) {
  const settings = options ?? {};
  const doc = container.ownerDocument;
  const sourceCount = Array.isArray(sources) ? sources.length : 0;
  const blocks = parseAnswer(markdown, sourceCount, settings);
  const keys = blocks.map((block) => JSON.stringify(block));
  const previous = shownBlocks.get(container);
  let kept = 0;
  if (previous && previous.length === container.childNodes.length) {
    while (kept < keys.length && kept < previous.length && keys[kept] === previous[kept]) kept += 1;
  }
  while (container.childNodes.length > kept) container.lastChild.remove();
  const fragment = doc.createDocumentFragment();
  for (let index = kept; index < blocks.length; index += 1) {
    fragment.append(buildBlock(doc, blocks[index], settings));
  }
  container.append(fragment);
  shownBlocks.set(container, keys);
}

/**
 * The answer as plain text for the clipboard: markdown syntax dropped, citations kept
 * as `[n]`, links followed by their address, then the numbered source list.
 *
 * @param {string} markdown
 * @param {Array<object>} sources
 * @returns {string}
 */
export function answerPlainText(markdown, sources) {
  const list = Array.isArray(sources) ? sources : [];
  const blocks = parseAnswer(markdown, list.length, { citations: "drop" });
  const parts = blocks.map((block) => {
    if (block.type === "heading" || block.type === "paragraph") return inlineText(block.inline);
    if (block.type === "quote") return `> ${inlineText(block.inline)}`;
    if (block.type === "list") {
      return block.items
        .map((item, index) => `${block.ordered ? `${index + 1}.` : "-"} ${inlineText(item)}`)
        .join("\n");
    }
    if (block.type === "code") return block.text;
    if (block.type === "table") return [block.header, ...block.rows].map((row) => row.join("\t")).join("\n");
    return "---";
  });
  let text = parts.join("\n\n");
  if (list.length > 0) {
    const lines = list.map((source, index) => {
      const shown = presentSource(source);
      const where = shown.url && shown.url !== shown.title ? ` — ${shown.url}` : "";
      return `[${index + 1}] ${shown.title}${where}`;
    });
    text += `${text ? "\n\n" : ""}Sources:\n${lines.join("\n")}`;
  }
  return text;
}

function inlineText(nodes) {
  let text = "";
  for (const node of nodes) {
    if (node.type === "text" || node.type === "code") text += node.value;
    else if (node.type === "citation") text += `[${node.number}]`;
    else if (node.type === "link") {
      const label = inlineText(node.children);
      text += label && label !== node.href ? `${label} (${node.href})` : node.href;
    } else text += inlineText(node.children);
  }
  return text;
}

function startsBlock(lines, index) {
  const line = lines[index];
  if (!line.trim()) return true;
  if (FENCE_OPEN.test(line)) return true;
  if (HEADING.test(line)) return true;
  if (RULE.test(line)) return true;
  if (QUOTE.test(line)) return true;
  if (BULLET.test(line) || ORDERED.test(line)) return true;
  if (line.includes("|") && index + 1 < lines.length && tableDivider(lines[index + 1])) return true;
  return false;
}

function tableDivider(line) {
  if (!line.includes("|")) return null;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => DIVIDER_CELL.test(cell)) ? cells : null;
}

function splitRow(line) {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|")) value = value.slice(0, -1);
  return value.split("|").map((cell) => cell.trim());
}

function fitRow(cells, length) {
  const row = cells.slice(0, length);
  while (row.length < length) row.push("");
  return row;
}

function isWordChar(char) {
  return typeof char === "string" && WORD_CHAR.test(char);
}

function parseInline(text, cite) {
  const nodes = [];
  let plain = "";
  let index = 0;
  let lastMarkerEnd = -1;

  const flushText = () => {
    if (!plain) return;
    nodes.push({ type: "text", value: plain });
    plain = "";
  };

  while (index < text.length) {
    const char = text[index];

    if (char === "`") {
      const close = text.indexOf("`", index + 1);
      if (close > index + 1) {
        flushText();
        nodes.push({ type: "code", value: text.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
      plain += char;
      index += 1;
      continue;
    }

    if (char === "*" && text[index + 1] === "*") {
      const close = text.indexOf("**", index + 2);
      if (close > index + 2) {
        flushText();
        nodes.push({ type: "strong", children: parseInline(text.slice(index + 2, close), cite) });
        index = close + 2;
        continue;
      }
      plain += char;
      index += 1;
      continue;
    }

    if (char === "*" || char === "_") {
      const previous = index > 0 ? text[index - 1] : "";
      const opener =
        index + 1 < text.length &&
        !/\s/.test(text[index + 1]) &&
        (char === "*" || !isWordChar(previous));
      if (opener) {
        const close = findEmphasisClose(text, char, index + 1);
        if (close > index + 1) {
          flushText();
          nodes.push({ type: "em", children: parseInline(text.slice(index + 1, close), cite) });
          index = close + 1;
          continue;
        }
      }
      plain += char;
      index += 1;
      continue;
    }

    if (char === "[") {
      const link = readLink(text, index);
      if (link) {
        const href = safeSourceUrl(link.destination);
        if (href) {
          flushText();
          nodes.push({ type: "link", href, children: parseInline(link.label, cite) });
        } else {
          // An unsafe destination keeps the whole construct as literal text.
          plain += text.slice(index, link.end);
        }
        index = link.end;
        continue;
      }
      const marker = readCitation(text, index, cite, lastMarkerEnd);
      if (marker) {
        lastMarkerEnd = marker.end;
        if (marker.numbers.length > 0) {
          flushText();
          for (const number of marker.numbers) {
            nodes.push(number <= cite.max ? { type: "citation", number } : { type: "citation", number, pending: true });
          }
        } else {
          // Every number was dropped: the marker goes, with the space that led up to it.
          plain = plain.replace(/[ \t]+$/, "");
          if (!plain && nodes.length === 0) {
            index = marker.end;
            while (text[index] === " " || text[index] === "\t") index += 1;
            continue;
          }
        }
        index = marker.end;
        continue;
      }
      plain += char;
      index += 1;
      continue;
    }

    plain += char;
    index += 1;
  }

  flushText();
  return nodes;
}

/**
 * The citation marker starting at [start], or null when the bracket is not one. `numbers`
 * holds the numbers to draw; it is empty when every number was dropped.
 */
function readCitation(text, start, cite, lastMarkerEnd) {
  const previous = start > 0 ? text[start - 1] : "";
  // `]` before a marker is a link label (`[text][1]`) unless it closed a marker itself.
  if (previous === "]" && lastMarkerEnd !== start) return null;
  if (previous === "!") return null;
  CITATION.lastIndex = start;
  const match = CITATION.exec(text);
  if (!match) return null;
  const end = start + match[0].length;
  if (text[end] === "(") return null;
  const numbers = match[1].split(",").map((part) => Number(part.trim()));
  if (numbers.some((number) => number < 1)) return null;
  const inRange = numbers.every((number) => number <= cite.max);
  // Providers glue markers to words ("storage[1]"), so a marker that cites existing sources
  // is a citation wherever it sits. Glued to a letter or digit with no source behind it,
  // it is an index such as `arr[3]` and stays text.
  const glued = previous !== "" && LETTER_OR_DIGIT.test(previous);
  if (inRange) return { numbers, end };
  if (cite.mode === "text" || (glued && cite.mode === "drop")) return null;
  if (cite.mode === "drop") return { numbers: numbers.filter((number) => number <= cite.max), end };
  return { numbers, end };
}

function findEmphasisClose(text, marker, from) {
  for (let cursor = from; cursor < text.length; cursor += 1) {
    if (text[cursor] !== marker) continue;
    if (cursor === from) continue;
    if (text[cursor + 1] === marker) continue;
    if (/\s/.test(text[cursor - 1])) continue;
    if (marker === "_" && isWordChar(text[cursor + 1])) continue;
    return cursor;
  }
  return -1;
}

function readLink(text, start) {
  let depth = 1;
  let cursor = start + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "[") depth += 1;
    else if (char === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
    cursor += 1;
  }
  if (cursor >= text.length || text[cursor + 1] !== "(") return null;

  let parens = 0;
  let end = cursor + 2;
  while (end < text.length) {
    const char = text[end];
    if (char === "\\") {
      end += 2;
      continue;
    }
    if (char === "(") parens += 1;
    else if (char === ")") {
      if (parens === 0) break;
      parens -= 1;
    }
    end += 1;
  }
  if (end >= text.length) return null;

  return {
    label: text.slice(start + 1, cursor),
    destination: text.slice(cursor + 2, end).trim(),
    end: end + 1,
  };
}

/** Inline code up to this many characters never splits across lines. */
const SHORT_CODE = 24;
/** Sentence punctuation that the app places before a citation run, never after it. */
const CLOSING_PUNCTUATION = /^[.,;:!?]+/;
const NEW_TAB = " (opens in a new tab)";

/** Provider and user text follows its own direction; the page chrome stays LTR. */
function textBlock(doc, name) {
  const element = doc.createElement(name);
  element.dir = "auto";
  return element;
}

/** A well that scrolls sideways on its own: reachable by keyboard and named. */
function scrollWell(element, label) {
  element.tabIndex = 0;
  element.setAttribute("role", "region");
  element.setAttribute("aria-label", label);
  return element;
}

function buildBlock(doc, block, options) {
  if (block.type === "heading") {
    // The page's own h1 is the question, so answer headings sit one level below it; the
    // class keeps the markdown level for styling.
    const heading = textBlock(doc, `h${Math.min(block.level + 1, 6)}`);
    heading.className = `md-h${block.level}`;
    appendInline(doc, heading, block.inline, options);
    return heading;
  }

  if (block.type === "quote") {
    // The direction belongs on the quote, so its rule follows the text's start edge.
    const quote = textBlock(doc, "blockquote");
    const paragraph = doc.createElement("p");
    appendInline(doc, paragraph, block.inline, options);
    quote.append(paragraph);
    return quote;
  }

  if (block.type === "paragraph") {
    const paragraph = textBlock(doc, "p");
    appendInline(doc, paragraph, block.inline, options);
    return paragraph;
  }

  if (block.type === "list") {
    // The list takes its direction from its items, so the markers and indent follow it.
    const list = textBlock(doc, block.ordered ? "ol" : "ul");
    for (const item of block.items) {
      const entry = doc.createElement("li");
      appendInline(doc, entry, item, options);
      list.append(entry);
    }
    return list;
  }

  if (block.type === "code") {
    const pre = scrollWell(doc.createElement("pre"), "Code");
    const code = doc.createElement("code");
    code.textContent = block.text;
    pre.append(code);
    return pre;
  }

  if (block.type === "table") {
    const wrap = scrollWell(doc.createElement("div"), "Table");
    wrap.className = "table-wrap";
    const table = doc.createElement("table");
    table.dir = "auto";
    const head = doc.createElement("thead");
    const headRow = doc.createElement("tr");
    for (const cell of block.header) {
      const th = doc.createElement("th");
      th.scope = "col";
      th.textContent = cell;
      headRow.append(th);
    }
    head.append(headRow);
    table.append(head);
    if (block.rows.length > 0) {
      const body = doc.createElement("tbody");
      for (const row of block.rows) {
        const tr = doc.createElement("tr");
        for (const cell of row) {
          const td = doc.createElement("td");
          td.textContent = cell;
          tr.append(td);
        }
        body.append(tr);
      }
      table.append(body);
    }
    wrap.append(table);
    return wrap;
  }

  if (block.type === "rule") return doc.createElement("hr");

  throw new Error(`Unknown block type: ${block.type}`);
}

function appendInline(doc, parent, nodes, options) {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];

    if (node.type === "citation") {
      index = appendCitationRun(doc, parent, nodes, index, options);
      continue;
    }

    if (node.type === "text") {
      parent.append(doc.createTextNode(node.value));
      continue;
    }

    if (node.type === "strong") {
      const strong = doc.createElement("strong");
      appendInline(doc, strong, node.children, options);
      parent.append(strong);
      continue;
    }

    if (node.type === "em") {
      const em = doc.createElement("em");
      appendInline(doc, em, node.children, options);
      parent.append(em);
      continue;
    }

    if (node.type === "code") {
      const code = doc.createElement("code");
      if (node.value.length <= SHORT_CODE) code.className = "is-short";
      code.textContent = node.value;
      parent.append(code);
      continue;
    }

    if (node.type === "link") {
      const link = doc.createElement("a");
      link.href = node.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.referrerPolicy = "no-referrer";
      // The link text is the provider's; show where it really goes.
      link.title = node.href;
      link.setAttribute("aria-label", `${inlineText(node.children) || node.href}${NEW_TAB}`);
      appendInline(doc, link, node.children, options);
      parent.append(link);
      continue;
    }

    throw new Error(`Unknown inline type: ${node.type}`);
  }
}

/**
 * Appends the citations starting at nodes[start] as one unbreakable run together with the
 * word before them and any sentence punctuation that followed them, which moves in front of
 * the pills as the app writes it: "…pilot project.¹" never strands a pill or a period at the
 * start of a line. Returns the index of the last node consumed.
 */
function appendCitationRun(doc, parent, nodes, start, options) {
  const pills = [];
  let index = start;
  while (index < nodes.length) {
    const node = nodes[index];
    if (node.type === "citation") {
      pills.push(buildCitation(doc, node, options));
      index += 1;
      continue;
    }
    // "[1] [2]" is one run; the space between the markers goes.
    if (node.type === "text" && !node.value.trim() && nodes[index + 1]?.type === "citation") {
      index += 1;
      continue;
    }
    break;
  }

  let punctuation = "";
  const after = nodes[index];
  if (after?.type === "text") {
    const match = CLOSING_PUNCTUATION.exec(after.value);
    if (match) {
      punctuation = match[0];
      const rest = after.value.slice(punctuation.length);
      nodes = nodes.slice();
      // Rewrites the following text without touching the caller's parsed blocks.
      nodes[index] = { type: "text", value: rest };
    }
  }

  const run = doc.createElement("span");
  run.className = "cite-run";
  const before = parent.lastChild;
  if (before?.nodeType === 3) {
    const value = before.data.replace(/\s+$/, "");
    const split = value.search(/\S+$/);
    if (split >= 0) {
      before.data = value.slice(0, split);
      run.append(value.slice(split));
      if (!before.data) before.remove();
    } else if (value) {
      before.data = value;
    } else {
      before.remove();
    }
  } else if (before?.nodeType === 1) {
    run.append(before);
  }
  if (punctuation) run.append(punctuation);
  // The first pill keeps a little air from the word; the rest sit close together.
  pills[0].classList.add("is-lead");
  run.append(...pills);
  parent.append(run);

  if (after?.type === "text") {
    const rest = nodes[index].value;
    if (rest) parent.append(doc.createTextNode(rest));
    return index;
  }
  return index - 1;
}

function buildCitation(doc, node, options) {
  const pending = node.pending === true;
  const citation = doc.createElement(pending ? "span" : "a");
  citation.className = pending ? "citation is-pending" : "citation";
  // Drawn as a bare number like the app; the brackets stay in the text for copy and search.
  const open = doc.createElement("span");
  open.className = "visually-hidden";
  open.textContent = "[";
  const close = doc.createElement("span");
  close.className = "visually-hidden";
  close.textContent = "]";
  citation.append(open, String(node.number), close);
  if (pending) {
    citation.setAttribute("aria-hidden", "true");
    return citation;
  }
  citation.href = `#source-${node.number}`;
  citation.setAttribute("aria-label", `Source ${node.number}`);
  if (typeof options.onCitation === "function") {
    citation.addEventListener("click", (event) => {
      event.preventDefault();
      options.onCitation(node.number);
    });
  }
  return citation;
}
