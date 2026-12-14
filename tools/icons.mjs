// Renders every extension and store icon from the one vector source, store/brand/mark.svg.
//
//   node tools/icons.mjs           # write icons/icon{16,32,48,96,128}.png, store/icon-master-128.png
//                                  # and store/promo/edge-logo-300x300.png
//   node tools/icons.mjs --check   # exit 1 when a committed PNG's pixels differ from a fresh render
//
// Dependency-free and deterministic: the mark is a few circles and a line, so each pixel's
// colour is computed exactly by sampling a 16x16 grid inside it (a box filter), with no
// rasterizer, font engine or browser involved. The same input gives the same pixels on every
// machine; `--check` compares decoded pixels, not PNG bytes, so a different zlib build does
// not count as drift.
//
// Sizes follow the Chrome guidance in store/REQUIREMENTS.md: the 128 px manifest and Chrome
// store icon is 96 px of artwork centred in 16 px of transparent padding; the smaller manifest
// sizes, the Edge/AMO master and the 300 px Edge logo are full-bleed.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodePng, readPng } from "./png.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const MARK_SOURCE = "store/brand/mark.svg";

/** Every PNG produced from the mark: file, canvas edge and artwork edge (centred). */
export const ICON_OUTPUTS = [
  { file: "icons/icon16.png", size: 16, artwork: 16 },
  { file: "icons/icon32.png", size: 32, artwork: 32 },
  { file: "icons/icon48.png", size: 48, artwork: 48 },
  { file: "icons/icon96.png", size: 96, artwork: 96 },
  { file: "icons/icon128.png", size: 128, artwork: 96 },
  { file: "store/icon-master-128.png", size: 128, artwork: 128 },
  { file: "store/promo/edge-logo-300x300.png", size: 300, artwork: 300 },
];

const SAMPLES = 16;

/**
 * Below this artwork size the true geometry straddles pixels and the lens turns to blur (at
 * 16 px the 5.6-unit stroke is 1.4 px, so no pixel of the ring is fully white). There the
 * glyph is fitted to the pixel grid: the ring moves so its centre sits on a pixel corner, the
 * hole's radius is rounded to whole pixels (crisp inner edge), and strokes are at least
 * MIN_STROKE_PX wide. The disc and the handle's position are untouched. Checked by eye at 1x
 * and enlarged.
 */
const FIT_BELOW_PX = 24;
const MIN_STROKE_PX = 1.7;

/**
 * Reads the mark's shapes from its SVG: a square viewBox and, in paint order, `circle`
 * (filled or stroked) and `line` elements with solid #RRGGBB paint. Anything else is refused
 * rather than silently dropped, so the PNGs can never disagree with the source.
 *
 * @returns {{ box: number, shapes: Array<object> }}
 */
export function parseMark(svg) {
  const viewBox = /<svg\b[^>]*\bviewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!viewBox || viewBox[1] !== viewBox[2]) throw new Error("mark.svg needs a square viewBox starting at 0 0");
  const box = Number(viewBox[1]);
  const body = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/^[\s\S]*?<svg\b[^>]*>/, "").replace(/<\/svg>\s*$/, "");

  const shapes = [];
  for (const match of body.matchAll(/<(\w+)\b([^>]*)\/>/g)) {
    const [, tag, attributeText] = match;
    const attributes = Object.fromEntries([...attributeText.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    const number = (name) => {
      const value = Number(attributes[name]);
      if (!Number.isFinite(value)) throw new Error(`mark.svg: <${tag}> needs a numeric ${name}`);
      return value;
    };
    const fill = paint(attributes.fill, tag);
    const stroke = paint(attributes.stroke, tag);
    const width = stroke ? number("stroke-width") : 0;
    const roundCaps = attributes["stroke-linecap"] === "round";

    if (tag === "circle") {
      const circle = { cx: number("cx"), cy: number("cy"), r: number("r") };
      if (fill) shapes.push({ kind: "disc", ...circle, color: fill });
      if (stroke) shapes.push({ kind: "ring", ...circle, half: width / 2, color: stroke });
    } else if (tag === "line") {
      if (!stroke) throw new Error("mark.svg: <line> needs a stroke");
      shapes.push({
        kind: "segment",
        x1: number("x1"),
        y1: number("y1"),
        x2: number("x2"),
        y2: number("y2"),
        half: width / 2,
        roundCaps,
        color: stroke,
      });
    } else {
      throw new Error(`mark.svg: <${tag}> is not supported by tools/icons.mjs`);
    }
  }
  if (shapes.length === 0) throw new Error("mark.svg has no shapes");
  if (body.replace(/<(\w+)\b[^>]*\/>/g, "").trim() !== "") {
    throw new Error("mark.svg may only contain self-closing circle and line elements");
  }
  return { box, shapes };
}

function paint(value, tag) {
  if (value === undefined || value === "none") return null;
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (!hex) throw new Error(`mark.svg: <${tag}> paint must be #RRGGBB or none, got ${value}`);
  const n = Number.parseInt(hex[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Fits the stroked shapes to the pixel grid for one artwork size (see FIT_BELOW_PX). Returns
 * the mark unchanged at larger sizes or when it has no ring to anchor the fit.
 */
export function fitToPixels(mark, artwork) {
  const ring = mark.shapes.find((shape) => shape.kind === "ring");
  if (artwork >= FIT_BELOW_PX || !ring) return mark;
  const px = artwork / mark.box; // output pixels per mark unit
  const dx = Math.round(ring.cx * px) / px - ring.cx;
  const dy = Math.round(ring.cy * px) / px - ring.cy;
  const minHalf = MIN_STROKE_PX / px / 2;
  const shapes = mark.shapes.map((shape) => {
    if (shape.kind === "disc") return shape;
    const half = Math.max(shape.half, minHalf);
    if (shape.kind === "ring") {
      const hole = Math.max(1, Math.round((shape.r - shape.half) * px)) / px;
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy, r: hole + half, half };
    }
    // The handle keeps its true position: moving it with the ring shortens it to a stub.
    return { ...shape, half };
  });
  return { ...mark, shapes };
}

function inside(shape, x, y) {
  if (shape.kind === "disc") {
    const dx = x - shape.cx;
    const dy = y - shape.cy;
    return dx * dx + dy * dy <= shape.r * shape.r;
  }
  if (shape.kind === "ring") {
    return Math.abs(Math.hypot(x - shape.cx, y - shape.cy) - shape.r) <= shape.half;
  }
  // Segment: distance to the line, clamped to the ends for round caps.
  const vx = shape.x2 - shape.x1;
  const vy = shape.y2 - shape.y1;
  const t = ((x - shape.x1) * vx + (y - shape.y1) * vy) / (vx * vx + vy * vy);
  if (!shape.roundCaps && (t < 0 || t > 1)) return false;
  const clamped = Math.min(1, Math.max(0, t));
  return Math.hypot(x - (shape.x1 + clamped * vx), y - (shape.y1 + clamped * vy)) <= shape.half;
}

/**
 * Renders the mark into an RGBA buffer: a `size` px square canvas with the `artwork` px mark
 * centred on it, fitted to the pixel grid when small. Each pixel averages SAMPLES² stratified
 * samples; the topmost shape covering a sample paints it.
 */
export function renderMark(mark, size, artwork = size) {
  if (!Number.isInteger(size) || !Number.isInteger(artwork) || artwork > size || (size - artwork) % 2 !== 0) {
    throw new Error(`cannot centre ${artwork} px of artwork on a ${size} px canvas`);
  }
  const offset = (size - artwork) / 2;
  const unit = mark.box / artwork; // mark units per output pixel
  const shapes = [...fitToPixels(mark, artwork).shapes].reverse(); // topmost first
  const rgba = Buffer.alloc(size * size * 4);
  const total = SAMPLES * SAMPLES;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let covered = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        const y = (py - offset + (sy + 0.5) / SAMPLES) * unit;
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const x = (px - offset + (sx + 0.5) / SAMPLES) * unit;
          for (const shape of shapes) {
            if (!inside(shape, x, y)) continue;
            r += shape.color[0];
            g += shape.color[1];
            b += shape.color[2];
            covered += 1;
            break;
          }
        }
      }
      const index = (py * size + px) * 4;
      if (covered > 0) {
        rgba[index] = Math.round(r / covered);
        rgba[index + 1] = Math.round(g / covered);
        rgba[index + 2] = Math.round(b / covered);
        rgba[index + 3] = Math.round((covered / total) * 255);
      }
    }
  }
  return rgba;
}

export function loadMark(root = ROOT) {
  return parseMark(readFileSync(path.join(root, MARK_SOURCE), "utf8"));
}

/** Renders every output; returns `[{ file, size, rgba, png }]` without writing. */
export function renderIcons(mark = loadMark()) {
  return ICON_OUTPUTS.map(({ file, size, artwork }) => {
    const rgba = renderMark(mark, size, artwork);
    return { file, size, rgba, png: encodePng({ width: size, height: size, rgba }) };
  });
}

/** Files whose committed pixels differ from a fresh render (missing files included). */
export function iconDrift(root = ROOT) {
  const drift = [];
  for (const icon of renderIcons(loadMark(root))) {
    const file = path.join(root, icon.file);
    if (!existsSync(file)) {
      drift.push(`${icon.file}: missing`);
      continue;
    }
    const committed = readPng(readFileSync(file));
    if (committed.width !== icon.size || committed.height !== icon.size) {
      drift.push(`${icon.file}: ${committed.width}x${committed.height}, expected ${icon.size}x${icon.size}`);
    } else if (!committed.rgba.equals(icon.rgba)) {
      drift.push(`${icon.file}: pixels differ from ${MARK_SOURCE}`);
    }
  }
  return drift;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: node tools/icons.mjs [--check]");
    return;
  }
  if (argv.includes("--check")) {
    const drift = iconDrift();
    for (const line of drift) console.error(`drift: ${line}`);
    console.log(drift.length === 0 ? `icons match ${MARK_SOURCE}` : `run npm run icons (${drift.length} file(s) drifted)`);
    process.exitCode = drift.length === 0 ? 0 : 1;
    return;
  }
  for (const icon of renderIcons()) {
    writeFileSync(path.join(ROOT, icon.file), icon.png);
    console.log(`${icon.file}  ${icon.size}x${icon.size}  ${icon.png.length} bytes`);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) main(process.argv.slice(2));
