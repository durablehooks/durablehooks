/**
 * The mark as `/favicon.ico`, for whatever asks for that address without
 * reading a page: crawlers, link unfurlers, a browser's bookmark of a file
 * that is not a page. The pages themselves link the mark as SVG
 * (`Head.tabIcon`); this draws the same mark, at the sizes an icon file
 * carries, as PNG inside an ICO, which every reader of ICO files since
 * Windows Vista takes.
 *
 * There is no image library in the build, and the mark is a rounded
 * square and one stroke, so it is drawn here: each pixel sampled 4×4
 * times against the shapes of `Head.tabIcon`'s SVG, in its own units.
 * Change the mark there and change it here.
 *
 * `Build.ts` writes it into the web Worker's static assets once per build.
 * It runs in Bun only, never in a Worker or a browser.
 */
import { deflateSync } from "node:zlib";

/** The sizes the file carries, in pixels: a tab's, a high-density tab's, a shortcut's. */
export const sizes = [16, 32, 48] as const;

type Point = readonly [number, number];

/** How far `p` is from the segment `a`–`b`. */
const toSegment = (p: Point, a: Point, b: Point): number => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const along = Math.max(
    0,
    Math.min(
      1,
      ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy),
    ),
  );
  return Math.hypot(p[0] - (a[0] + along * dx), p[1] - (a[1] + along * dy));
};

/**
 * Whether a point of the 32-unit square is in the rounded square
 * (`<rect width="32" height="32" rx="9">`).
 */
const inSquare = (x: number, y: number): boolean => {
  const r = 9;
  const cx = Math.min(Math.max(x, r), 32 - r);
  const cy = Math.min(Math.max(y, r), 32 - r);
  return (
    x >= 0 && x <= 32 && y >= 0 && y <= 32 && Math.hypot(x - cx, y - cy) <= r
  );
};

/**
 * Whether a point of the 32-unit square is under the stroke: the group's
 * `translate(6 6) scale(1.25)` undone, then `M6 3.2v6.3a3 3 0 0 0 6 0V8.2`
 * with a stroke 1.8 wide and round caps, and the dot at its start
 * (`r=".6"`, stroked as well).
 */
const inStroke = (x: number, y: number): boolean => {
  const p: Point = [(x - 6) / 1.25, (y - 6) / 1.25];
  const half = 0.9;
  if (toSegment(p, [6, 3.2], [6, 9.5]) <= half) return true;
  if (toSegment(p, [12, 9.5], [12, 8.2]) <= half) return true;
  // The arc from (6, 9.5) to (12, 9.5) about (9, 9.5), through the bottom.
  if (p[1] >= 9.5 && Math.abs(Math.hypot(p[0] - 9, p[1] - 9.5) - 3) <= half) {
    return true;
  }
  return Math.hypot(p[0] - 6, p[1] - 3.2) <= 0.6 + half;
};

/** The mark at `size` pixels square, as RGBA rows. */
export const pixels = (size: number): Uint8Array => {
  const out = new Uint8Array(size * size * 4);
  const samples = 4;
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      // Premultiplied sums of the samples' colours.
      let [r, g, b, a] = [0, 0, 0, 0];
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = ((column + (sx + 0.5) / samples) * 32) / size;
          const y = ((row + (sy + 0.5) / samples) * 32) / size;
          if (!inSquare(x, y)) continue;
          // #fff on #171717.
          const shade = inStroke(x, y) ? 255 : 0x17;
          r += shade;
          g += shade;
          b += shade;
          a += 255;
        }
      }
      const at = (row * size + column) * 4;
      const n = samples * samples;
      out[at + 3] = Math.round(a / n);
      if (a > 0) {
        out[at] = Math.round((r * 255) / a);
        out[at + 1] = Math.round((g * 255) / a);
        out[at + 2] = Math.round((b * 255) / a);
      }
    }
  }
  return out;
};

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const head = new Uint8Array(8);
  const view = new DataView(head.buffer);
  view.setUint32(0, data.length);
  head.set(new TextEncoder().encode(type), 4);
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(
    0,
    crc32(concat([head.subarray(4), data])),
  );
  return concat([head, data, tail]);
};

/** The mark at `size` pixels square, as a PNG file. */
export const png = (size: number): Uint8Array => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  // 8 bits a channel, RGBA, no interlacing.
  header.set([8, 6, 0, 0, 0], 8);
  const rgba = pixels(size);
  // Each row starts with its filter: none.
  const raw = new Uint8Array(size * (size * 4 + 1));
  for (let row = 0; row < size; row++) {
    raw.set(
      rgba.subarray(row * size * 4, (row + 1) * size * 4),
      row * (size * 4 + 1) + 1,
    );
  }
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
    chunk("IEND", new Uint8Array()),
  ]);
};

/** The icon file: a PNG of the mark at each of `sizes`. */
export const ico = (): Uint8Array => {
  const images = sizes.map(png);
  const header = new Uint8Array(6 + 16 * images.length);
  const view = new DataView(header.buffer);
  view.setUint16(2, 1, true); // An icon, not a cursor.
  view.setUint16(4, images.length, true);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    const size = sizes[index] ?? 0;
    // A width or height of 256 is written 0; none here is.
    view.setUint8(entry, size);
    view.setUint8(entry + 1, size);
    view.setUint16(entry + 4, 1, true); // Planes.
    view.setUint16(entry + 6, 32, true); // Bits a pixel.
    view.setUint32(entry + 8, image.length, true);
    view.setUint32(entry + 12, offset, true);
    offset += image.length;
  });
  return concat([header, ...images]);
};
