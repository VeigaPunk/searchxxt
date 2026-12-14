import test from "node:test";
import assert from "node:assert/strict";

import { ICON_OUTPUTS, iconDrift, loadMark, parseMark, renderMark } from "../tools/icons.mjs";

const alphaAt = (rgba, size, x, y) => rgba[(y * size + x) * 4 + 3];

test("every committed icon matches a fresh render of store/brand/mark.svg", () => {
  assert.deepEqual(iconDrift(), [], "run npm run icons and commit the PNGs");
});

test("the mark is the Search app's lens on a #1F40ED disc", () => {
  const { box, shapes } = loadMark();
  assert.equal(box, 64);
  assert.deepEqual(
    shapes.map((shape) => shape.kind),
    ["disc", "ring", "segment"],
  );
  assert.deepEqual(shapes[0].color, [0x1f, 0x40, 0xed]);
  assert.deepEqual(shapes[1], { kind: "ring", cx: 29.6, cy: 29.6, r: 11, half: 2.8, color: [255, 255, 255] });
  assert.equal(shapes[2].roundCaps, true);
});

test("the 128 px icon is 96 px of artwork inside 16 px of transparent padding", () => {
  const { size, artwork } = ICON_OUTPUTS.find((icon) => icon.file === "icons/icon128.png");
  assert.equal(size, 128);
  assert.equal(artwork, 96);
  const rgba = renderMark(loadMark(), size, artwork);
  for (let index = 0; index < size; index += 1) {
    for (const [x, y] of [[index, 15], [index, 112], [15, index], [112, index]]) {
      assert.equal(alphaAt(rgba, size, x, y), 0, `pixel ${x},${y} should be padding`);
    }
  }
  // The disc touches the artwork box: its top-centre pixel row 16 is opaque.
  assert.equal(alphaAt(rgba, size, 63, 16), 255);
});

test("the 16 px icon has a fully white ring and a clean hole", () => {
  const mark = loadMark();
  const rgba = renderMark(mark, 16);
  const pixel = (x, y) => [...rgba.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
  // Grid fitting puts the hole on whole pixels: the four centre pixels are pure disc blue,
  // and the ring's left and top edges have fully white pixels rather than a blur.
  for (const [x, y] of [[6, 6], [6, 7], [7, 6], [7, 7]]) assert.deepEqual(pixel(x, y), [0x1f, 0x40, 0xed, 255]);
  assert.ok([3, 4].some((x) => pixel(x, 6).slice(0, 3).every((channel) => channel === 255)));
  assert.ok([3, 4].some((y) => pixel(6, y).slice(0, 3).every((channel) => channel === 255)));
});

test("unsupported SVG content is refused instead of dropped", () => {
  const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;
  assert.throws(() => parseMark(svg('<rect width="64" height="64" fill="#000000"/>')), /<rect> is not supported/);
  assert.throws(() => parseMark(svg('<circle cx="1" cy="1" r="1" fill="red"/>')), /#RRGGBB/);
  assert.throws(() => parseMark(svg('<g><circle cx="1" cy="1" r="1" fill="#000000"/></g>')), /self-closing/);
  assert.throws(() => parseMark('<svg viewBox="0 0 64 32"></svg>'), /square viewBox/);
});
