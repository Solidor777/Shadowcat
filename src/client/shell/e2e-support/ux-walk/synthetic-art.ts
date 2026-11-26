import { deflateSync } from "node:zlib";

/** The width of the synthetic maps, in pixels. */
export const MAP_WIDTH = 1400;

/** The height of the synthetic maps, in pixels. */
export const MAP_HEIGHT = 1050;

/** The side of one grid cell on the synthetic maps, in pixels (20 x 15 cells). */
export const GRID_PX = 70;

/** One wall segment in map pixels. */
export interface WallSegment {
  /** The start x. */
  x1: number;
  /** The start y. */
  y1: number;
  /** The end x. */
  x2: number;
  /** The end y. */
  y2: number;
}

/** The keep's wall lines: the four map edges and the interior wall at x = 700 with a door gap from
 * y = 420 to y = 630. The keep map paints its wall bands along these lines and the seeded scene
 * carries a wall document for each, so the picture and the walls cannot disagree. */
export const KEEP_WALLS: readonly WallSegment[] = [
  { x1: 0, y1: 0, x2: MAP_WIDTH, y2: 0 },
  { x1: MAP_WIDTH, y1: 0, x2: MAP_WIDTH, y2: MAP_HEIGHT },
  { x1: MAP_WIDTH, y1: MAP_HEIGHT, x2: 0, y2: MAP_HEIGHT },
  { x1: 0, y1: MAP_HEIGHT, x2: 0, y2: 0 },
  { x1: 700, y1: 0, x2: 700, y2: 420 },
  { x1: 700, y1: 630, x2: 700, y2: MAP_HEIGHT },
];

/** The side length of the token art, in pixels. */
const TOKEN_SIZE = 256;

/** The token disc's radius, in pixels. */
const TOKEN_RADIUS = 120;

/** The token ring's width, in pixels. */
const TOKEN_RING = 8;

/** The width of a grid line, in pixels. */
const LINE_PX = 2;

/** The width of a wall band, in pixels. */
const WALL_BAND_PX = 14;

/** An opaque colour as `[r, g, b]`. */
type Rgb = readonly [number, number, number];

/**
 * Parses a `#rrggbb` colour.
 * @param hex The colour text.
 * @returns The red, green and blue bytes.
 * @example
 * ```ts
 * rgb("#b8b0a0"); // [184, 176, 160]
 * ```
 */
function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** The CRC-32 lookup table of the PNG chunk checksum (polynomial 0xedb88320). */
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * The CRC-32 of some bytes, as the PNG format computes it for each chunk.
 * Source: W3C PNG specification, "CRC algorithm" annex.
 * @param bytes The bytes to checksum.
 * @returns The unsigned 32-bit checksum.
 * @example
 * ```ts
 * crc32(Buffer.from("IEND", "ascii")).toString(16); // "ae426082"
 * ```
 */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Builds one PNG chunk: length, type, data and the CRC over type and data.
 * @param type The four-letter chunk type.
 * @param data The chunk data.
 * @returns The chunk bytes.
 * @example
 * ```ts
 * const end = chunk("IEND", Buffer.alloc(0));
 * ```
 */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/**
 * Encodes 8-bit RGBA pixels as a PNG: the signature, an IHDR chunk, one zlib-compressed IDAT chunk
 * whose rows each start with filter byte 0 (none), and IEND. Deterministic: the same pixels give the
 * same bytes. Source: W3C PNG specification, chunk layout and filter method 0.
 * @param width The width in pixels.
 * @param height The height in pixels.
 * @param rgba The pixels, four bytes each, row by row.
 * @returns The PNG file bytes.
 * @example
 * ```ts
 * const png = encodePng(1, 1, new Uint8Array([255, 0, 0, 255]));
 * ```
 */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: truecolour with alpha
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const at = y * (stride + 1);
    raw[at] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, at + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Fills an axis-aligned rectangle, clipped to the image.
 * @param rgba The pixel buffer.
 * @param width The image width.
 * @param height The image height.
 * @param rect The rectangle: left, top, right and bottom edges (right and bottom exclusive).
 * @param color The fill colour.
 * @example
 * ```ts
 * fillRect(new Uint8Array(16), 2, 2, [0, 0, 1, 1], [255, 0, 0]);
 * ```
 */
function fillRect(
  rgba: Uint8Array,
  width: number,
  height: number,
  rect: readonly [number, number, number, number],
  color: Rgb,
): void {
  const [left, top, right, bottom] = rect;
  for (let y = Math.max(0, top); y < Math.min(height, bottom); y += 1) {
    for (let x = Math.max(0, left); x < Math.min(width, right); x += 1) {
      const at = (y * width + x) * 4;
      rgba[at] = color[0];
      rgba[at + 1] = color[1];
      rgba[at + 2] = color[2];
      rgba[at + 3] = 255;
    }
  }
}

/**
 * A synthetic battle map: a flat floor, 2 px grid lines every `GRID_PX`, and for the keep dark wall
 * bands centred on each `KEEP_WALLS` line. The crypt differs in colour and has no walls.
 * @param kind Which map.
 * @returns The PNG bytes, `MAP_WIDTH` x `MAP_HEIGHT`.
 * @example
 * ```ts
 * const png = syntheticMapPng("keep");
 * ```
 */
export function syntheticMapPng(kind: "keep" | "crypt"): Buffer {
  const floor = rgb(kind === "keep" ? "#b8b0a0" : "#6f7480");
  const line = rgb(kind === "keep" ? "#8c8474" : "#4a4f5a");
  const rgba = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  fillRect(rgba, MAP_WIDTH, MAP_HEIGHT, [0, 0, MAP_WIDTH, MAP_HEIGHT], floor);
  for (let x = 0; x < MAP_WIDTH; x += GRID_PX) fillRect(rgba, MAP_WIDTH, MAP_HEIGHT, [x, 0, x + LINE_PX, MAP_HEIGHT], line);
  for (let y = 0; y < MAP_HEIGHT; y += GRID_PX) fillRect(rgba, MAP_WIDTH, MAP_HEIGHT, [0, y, MAP_WIDTH, y + LINE_PX], line);
  if (kind === "keep") {
    const wall = rgb("#3b352c");
    const half = WALL_BAND_PX / 2;
    for (const w of KEEP_WALLS) {
      const left = Math.min(w.x1, w.x2) - half;
      const right = Math.max(w.x1, w.x2) + half;
      const top = Math.min(w.y1, w.y2) - half;
      const bottom = Math.max(w.y1, w.y2) + half;
      fillRect(rgba, MAP_WIDTH, MAP_HEIGHT, [left, top, right, bottom], wall);
    }
  }
  return encodePng(MAP_WIDTH, MAP_HEIGHT, rgba);
}

/**
 * The synthetic token art: a blue disc with a light ring on a transparent background.
 * @returns The PNG bytes, 256 x 256.
 * @example
 * ```ts
 * const png = syntheticTokenPng();
 * ```
 */
export function syntheticTokenPng(): Buffer {
  const fill = rgb("#3a6ea5");
  const ring = rgb("#f0f0f0");
  const rgba = new Uint8Array(TOKEN_SIZE * TOKEN_SIZE * 4);
  const centre = TOKEN_SIZE / 2;
  for (let y = 0; y < TOKEN_SIZE; y += 1) {
    for (let x = 0; x < TOKEN_SIZE; x += 1) {
      const distance = Math.hypot(x + 0.5 - centre, y + 0.5 - centre);
      if (distance > TOKEN_RADIUS) continue;
      const colour = distance > TOKEN_RADIUS - TOKEN_RING ? ring : fill;
      fillRect(rgba, TOKEN_SIZE, TOKEN_SIZE, [x, y, x + 1, y + 1], colour);
    }
  }
  return encodePng(TOKEN_SIZE, TOKEN_SIZE, rgba);
}
