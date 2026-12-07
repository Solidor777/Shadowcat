// @vitest-environment node
import { crc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { GRID_PX, KEEP_WALLS, MAP_HEIGHT, MAP_WIDTH, encodePng, syntheticMapPng, syntheticTokenPng } from "./synthetic-art";

/** Concatenates the payloads of every IDAT chunk of a PNG.
 * @param png The PNG bytes.
 * @returns The joined IDAT payloads.
 * @example
 * ```ts
 * const data = idatBytes(syntheticTokenPng());
 * ```
 */
function idatBytes(png: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") parts.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return Buffer.concat(parts);
}

/** Reads one pixel of an 8-bit RGBA, filter-0 PNG.
 * @param png The PNG bytes.
 * @param width The image width.
 * @param x The column.
 * @param y The row.
 * @returns The `[r, g, b, a]` bytes.
 * @example
 * ```ts
 * const rgba = pixelAt(syntheticTokenPng(), 256, 0, 0);
 * ```
 */
function pixelAt(png: Buffer, width: number, x: number, y: number): number[] {
  const raw = inflateSync(idatBytes(png));
  const at = y * (1 + width * 4) + 1 + x * 4;
  return [...raw.subarray(at, at + 4)];
}

describe("synthetic art", () => {
  it("writes a PNG signature and the IHDR size", () => {
    const png = syntheticMapPng("keep");
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(MAP_WIDTH);
    expect(png.readUInt32BE(20)).toBe(MAP_HEIGHT);
  });

  it("produces identical bytes on every call", () => {
    expect(syntheticMapPng("crypt").equals(syntheticMapPng("crypt"))).toBe(true);
    expect(syntheticTokenPng().equals(syntheticTokenPng())).toBe(true);
  });

  it("inflates to one filter byte plus four bytes per pixel on every row", () => {
    const raw = inflateSync(idatBytes(encodePng(3, 2, new Uint8Array(24))));
    expect(raw.length).toBe(2 * (1 + 3 * 4));
  });

  it("paints the keep floor, grid line and wall band in the pinned colours", () => {
    const png = syntheticMapPng("keep");
    expect(pixelAt(png, MAP_WIDTH, 100, 100)).toEqual([0xb8, 0xb0, 0xa0, 255]);
    expect(pixelAt(png, MAP_WIDTH, 2 * GRID_PX, 100)).toEqual([0x8c, 0x84, 0x74, 255]);
    expect(pixelAt(png, MAP_WIDTH, 700, 200)).toEqual([0x3b, 0x35, 0x2c, 255]);
    expect(pixelAt(png, MAP_WIDTH, 700, 525)).not.toEqual([0x3b, 0x35, 0x2c, 255]);
  });

  it("paints the crypt without walls", () => {
    const png = syntheticMapPng("crypt");
    expect(pixelAt(png, MAP_WIDTH, 100, 100)).toEqual([0x6f, 0x74, 0x80, 255]);
    expect(pixelAt(png, MAP_WIDTH, 700, 200)).toEqual([0x4a, 0x4f, 0x5a, 255]);
    expect(pixelAt(png, MAP_WIDTH, 705, 200)).toEqual([0x6f, 0x74, 0x80, 255]);
  });

  it("leaves a door gap from y 420 to y 630 in the interior wall", () => {
    const interior = KEEP_WALLS.filter((wall) => wall.x1 === 700 && wall.x2 === 700);
    expect(interior.map((wall) => [Math.min(wall.y1, wall.y2), Math.max(wall.y1, wall.y2)])).toEqual([
      [0, 420],
      [630, 1050],
    ]);
  });

  it("writes a correct CRC-32 on every chunk", () => {
    for (const png of [syntheticMapPng("keep"), syntheticTokenPng(), encodePng(3, 2, new Uint8Array(24))]) {
      let offset = 8;
      let chunks = 0;
      while (offset < png.length) {
        const length = png.readUInt32BE(offset);
        const typeAndData = png.subarray(offset + 4, offset + 8 + length);
        expect(png.readUInt32BE(offset + 8 + length)).toBe(crc32(typeAndData));
        offset += 12 + length;
        chunks += 1;
      }
      expect(chunks).toBe(3);
    }
    const tiny = encodePng(1, 1, new Uint8Array(4));
    expect(tiny.readUInt32BE(tiny.length - 4)).toBe(0xae426082);
  });

  it("draws the token disc, ring and transparent corner", () => {
    const png = syntheticTokenPng();
    expect(pixelAt(png, 256, 128, 128)).toEqual([0x3a, 0x6e, 0xa5, 255]);
    expect(pixelAt(png, 256, 128 + 116, 128)).toEqual([0xf0, 0xf0, 0xf0, 255]);
    expect(pixelAt(png, 256, 0, 0)[3]).toBe(0);
  });
});
