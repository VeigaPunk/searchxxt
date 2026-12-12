// Answer rendering in two halves: `parseAnswer` turns the markdown subset into
// plain objects (testable under Node, no DOM), `renderAnswer` builds those objects
// with createElement and textContent only. No HTML string is ever parsed here.

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const RULE = /^\s{0,3}-{3,}\s*$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const ORDERED = /^\s*\d+\.\s+(.*)$/;
const DIVIDER_CELL = /^:?-{3,}:?$/;
const CITATION = /\[(\d+)\]/y;
const WORD_CHAR = /[A-Za-z0-9_]/;

/**
 * Parses the answer markdown subset into block objects.
 * Citations are only recognised up to [sourceCount], the app's rule.
 *
 * @param {string} markdown
 * @param {number} sourceCount
 * @returns {Array<object>}
 */
export function parseAnswer(markdown, sourceCount) {
  const text = String(markdown ?? "").replace(/\r\n?/g, "\n");
  const maxCitation = Number.isFinite(sourceCount) && sourceCount > 0 ? Math.floor(sourceCount) : 0;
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
        inline: parseInline(heading[2].trim(), maxCitation),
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

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const itemPattern = isOrdered ? ORDERED : BULLET;
      const items = [];
      while (index < lines.length) {
        const item = itemPattern.exec(lines[index]);
        if (!item) break;
        items.push(parseInline(item[1].trim(), maxCitation));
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
    blocks.push({ type: "paragraph", inline: parseInline(parts.join(" "), maxCitation) });
  }

  return blocks;
}

/**
 * Builds [container]'s children from [markdown]. Clears the container first.
 * Every link opens in a new tab without a referrer.
 *
 * @param {Element} container
 * @param {string} markdown
 * @param {Array<object>} sources only the count matters here; they feed the citation range
 * @param {{ onCitation?: (number: number) => void }} [options]
 */
export function renderAnswer(container, markdown, sources, options) {
  const settings = options ?? {};
  const doc = container.ownerDocument;
  const sourceCount = Array.isArray(sources) ? sources.length : 0;
  const blocks = parseAnswer(markdown, sourceCount);
  const fragment = doc.createDocumentFragment();
  for (const block of blocks) fragment.append(buildBlock(doc, block, settings));
  container.replaceChildren(fragment);
}

function startsBlock(lines, index) {
  const line = lines[index];
  if (!line.trim()) return true;
  if (FENCE_OPEN.test(line)) return true;
  if (HEADING.test(line)) return true;
  if (RULE.test(line)) return true;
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

function parseInline(text, maxCitation) {
  const nodes = [];
  let plain = "";
  let index = 0;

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
        nodes.push({ type: "strong", children: parseInline(text.slice(index + 2, close), maxCitation) });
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
          nodes.push({ type: "em", children: parseInline(text.slice(index + 1, close), maxCitation) });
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
        const href = httpDestination(link.destination);
        if (href) {
          flushText();
          nodes.push({ type: "link", href, children: parseInline(link.label, maxCitation) });
        } else {
          // An unsafe destination keeps the whole construct as literal text.
          plain += text.slice(index, link.end);
        }
        index = link.end;
        continue;
      }
      if (maxCitation > 0) {
        CITATION.lastIndex = index;
        const citation = CITATION.exec(text);
        if (citation) {
          const number = Number(citation[1]);
          if (number >= 1 && number <= maxCitation) {
            flushText();
            nodes.push({ type: "citation", number });
            index += citation[0].length;
            continue;
          }
        }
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

function httpDestination(value) {
  const destination = String(value ?? "").trim();
  if (!destination) return null;
  try {
    const parsed = new URL(destination);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? destination : null;
  } catch {
    return null;
  }
}

function buildBlock(doc, block, options) {
  if (block.type === "heading") {
    const heading = doc.createElement(`h${block.level}`);
    appendInline(doc, heading, block.inline, options);
    return heading;
  }

  if (block.type === "paragraph") {
    const paragraph = doc.createElement("p");
    appendInline(doc, paragraph, block.inline, options);
    return paragraph;
  }

  if (block.type === "list") {
    const list = doc.createElement(block.ordered ? "ol" : "ul");
    for (const item of block.items) {
      const entry = doc.createElement("li");
      appendInline(doc, entry, item, options);
      list.append(entry);
    }
    return list;
  }

  if (block.type === "code") {
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    code.textContent = block.text;
    pre.append(code);
    return pre;
  }

  if (block.type === "table") {
    const wrap = doc.createElement("div");
    wrap.className = "table-wrap";
    const table = doc.createElement("table");
    const head = doc.createElement("thead");
    const headRow = doc.createElement("tr");
    for (const cell of block.header) {
      const th = doc.createElement("th");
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
  for (const node of nodes) {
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
      code.textContent = node.value;
      parent.append(code);
      continue;
    }

    if (node.type === "link") {
      const link = doc.createElement("a");
      link.href = node.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      // The link text is the provider's; show where it really goes.
      link.title = node.href;
      appendInline(doc, link, node.children, options);
      parent.append(link);
      continue;
    }

    if (node.type === "citation") {
      const citation = doc.createElement("a");
      citation.className = "citation";
      citation.href = `#source-${node.number}`;
      citation.textContent = `[${node.number}]`;
      if (typeof options.onCitation === "function") {
        citation.addEventListener("click", (event) => {
          event.preventDefault();
          options.onCitation(node.number);
        });
      }
      parent.append(citation);
      continue;
    }

    throw new Error(`Unknown inline type: ${node.type}`);
  }
}
