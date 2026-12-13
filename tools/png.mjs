// Minimal dependency-free PNG reader/writer, used to derive store icons at the
// sizes each store asks for without pulling in an image library.
//
//   import { pngSize, readPng, encodePng, resizePng } from "./png.mjs";
//
// The reader supports what our own assets use: 8-bit RGB and RGBA, no
// interlacing, all five scanline filters. The writer emits 8-bit RGBA with
// filter 0 and a deterministic zlib stream, so a resize of the same input is
// byte-identical on every run.

import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Reads width and height from a PNG's IHDR chunk without decoding pixels. */
export function pngSize(buffer) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("not a PNG file");
  }
  if (buffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("PNG has no IHDR chunk");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * True when the PNG can carry transparency: an alpha color type (4 or 6) or a
 * tRNS chunk. App Store Connect rejects screenshots like that.
 */
export function pngHasAlpha(buffer) {
  pngSize(buffer);
  const colorType = buffer[25];
  if (colorType === 4 || colorType === 6) return true;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    offset += 12 + length;
  }
  return false;
}

/**
 * Re-encodes a PNG as 8-bit RGB with no alpha channel, compositing any
 * transparency over [background] (an [r, g, b] triple, white by default).
 */
export function flattenPng(buffer, background = [255, 255, 255]) {
  const { width, height, rgba } = readPng(buffer);
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4;
      const to = y * (stride + 1) + 1 + x * 3;
      const alpha = rgba[from + 3] / 255;
      for (let channel = 0; channel < 3; channel += 1) {
        raw[to + channel] = Math.round(rgba[from + channel] * alpha + background[channel] * (1 - alpha));
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Decodes a non-interlaced 8-bit RGB/RGBA PNG into RGBA pixels.
 *
 * @returns {{ width: number, height: number, rgba: Buffer }}
 */
export function readPng(buffer) {
  const { width, height } = pngSize(buffer);
  let offset = 8;
  let bitDepth = null;
  let colorType = null;
  let interlace = null;
  const idat = [];
  let sawEnd = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (data.length !== length) throw new Error("truncated PNG chunk");
    if (type === "IHDR") {
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      sawEnd = true;
      break;
    }
    offset += 12 + length;
  }
  if (!sawEnd) throw new Error("PNG has no IEND chunk");
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth: ${bitDepth}`);
  if (colorType !== 2 && colorType !== 6) throw new Error(`unsupported PNG color type: ${colorType}`);
  if (interlace !== 0) throw new Error("interlaced PNGs are not supported");

  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error("truncated PNG pixel data");
  // Two row buffers: Paeth needs the previous row's upper-left byte, which an
  // in-place single buffer has already overwritten with the current row.
  let previous = Buffer.alloc(stride);
  let pixels = Buffer.alloc(stride);
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[x - channels] : 0;
      const above = previous[x];
      const aboveLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += above;
      else if (filter === 3) value += (left + above) >> 1;
      else if (filter === 4) {
        const estimate = left + above - aboveLeft;
        const da = Math.abs(estimate - left);
        const db = Math.abs(estimate - above);
        const dc = Math.abs(estimate - aboveLeft);
        value += da <= db && da <= dc ? left : db <= dc ? above : aboveLeft;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter type: ${filter}`);
      }
      pixels[x] = value & 0xff;
    }
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = (y * width + x) * 4;
      rgba[target] = pixels[source];
      rgba[target + 1] = pixels[source + 1];
      rgba[target + 2] = pixels[source + 2];
      rgba[target + 3] = channels === 4 ? pixels[source + 3] : 255;
    }
    [previous, pixels] = [pixels, previous];
  }
  return { width, height, rgba };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])), 0);
  return Buffer.concat([header, data, crc]);
}

/** Encodes RGBA pixels as an 8-bit PNG with deterministic bytes. */
export function encodePng({ width, height, rgba }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("encodePng needs positive integer dimensions");
  }
  if (rgba.length !== width * height * 4) throw new Error("encodePng pixel buffer size mismatch");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Centers a square PNG on a transparent canvas, used for the Chrome store icon
 * (96 px of artwork inside a 128 px image, per the Chrome Web Store guidance).
 */
export function padPng(buffer, canvasSize, contentSize = null) {
  const source = readPng(buffer);
  if (source.width !== source.height) throw new Error("padPng needs a square image");
  const content = contentSize ?? source.width;
  if (content > canvasSize) throw new Error(`content ${content}px does not fit a ${canvasSize}px canvas`);
  const offset = Math.floor((canvasSize - content) / 2);
  const out = Buffer.alloc(canvasSize * canvasSize * 4);
  for (let y = 0; y < content; y += 1) {
    const sourceRow = Math.floor(y * (source.height / content));
    for (let x = 0; x < content; x += 1) {
      const sourceColumn = Math.floor(x * (source.width / content));
      const from = (sourceRow * source.width + sourceColumn) * 4;
      const to = ((y + offset) * canvasSize + (x + offset)) * 4;
      out[to] = source.rgba[from];
      out[to + 1] = source.rgba[from + 1];
      out[to + 2] = source.rgba[from + 2];
      out[to + 3] = source.rgba[from + 3];
    }
  }
  return encodePng({ width: canvasSize, height: canvasSize, rgba: out });
}

/**
 * Area-averaging downscale to a square. Used to derive every manifest icon from
 * the 128 px master, so the sizes stay visually identical.
 *
 * @param {Buffer} buffer source PNG
 * @param {number} size target edge length
 * @returns {Buffer} PNG bytes
 */
export function resizePng(buffer, size) {
  const source = readPng(buffer);
  if (size === source.width && source.height === size) return buffer;
  if (size > source.width) {
    throw new Error(`refusing to upscale ${source.width}px to ${size}px`);
  }
  const out = Buffer.alloc(size * size * 4);
  const scale = source.width / size;
  for (let y = 0; y < size; y += 1) {
    const y0 = y * scale;
    const y1 = (y + 1) * scale;
    for (let x = 0; x < size; x += 1) {
      const x0 = x * scale;
      const x1 = (x + 1) * scale;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let weight = 0;
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy += 1) {
        const coverY = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx += 1) {
          const cover = coverY * (Math.min(x1, sx + 1) - Math.max(x0, sx));
          const index = (sy * source.width + sx) * 4;
          const alpha = source.rgba[index + 3] / 255;
          r += source.rgba[index] * alpha * cover;
          g += source.rgba[index + 1] * alpha * cover;
          b += source.rgba[index + 2] * alpha * cover;
          a += alpha * cover;
          weight += cover;
        }
      }
      const target = (y * size + x) * 4;
      if (a > 0) {
        out[target] = Math.round(r / a);
        out[target + 1] = Math.round(g / a);
        out[target + 2] = Math.round(b / a);
      }
      out[target + 3] = Math.round((a / weight) * 255);
    }
  }
  return encodePng({ width: size, height: size, rgba: out });
}
