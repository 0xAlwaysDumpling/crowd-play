import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { coarsePixelHash, decodePng, pngPixelHash } from "./pixels.js";

/** Builds an RGBA PNG using a different filter on each row, to exercise all five. */
function png(width: number, height: number, px: (x: number, y: number) => [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const rows: Buffer[] = [];
  const prev = Buffer.alloc(width * 4);
  for (let y = 0; y < height; y++) {
    const cur = Buffer.alloc(width * 4);
    for (let x = 0; x < width; x++) {
      const [r, g, b] = px(x, y);
      cur.set([r, g, b, 255], x * 4);
    }
    const f = y % 5;
    const line = Buffer.alloc(width * 4 + 1);
    line[0] = f;
    for (let i = 0; i < width * 4; i++) {
      const a = i >= 4 ? cur[i - 4]! : 0;
      const bb = y > 0 ? prev[i]! : 0;
      const c = i >= 4 && y > 0 ? prev[i - 4]! : 0;
      const p = a + bb - c;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? bb : f === 3 ? (a + bb) >> 1 : Math.abs(p - a) <= Math.abs(p - bb) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - bb) <= Math.abs(p - c) ? bb : c;
      line[i + 1] = (cur[i]! - pred) & 0xff;
    }
    rows.push(line);
    cur.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

describe("pixel hash", () => {
  it("decodes all five PNG row filters exactly", () => {
    const img = decodePng(png(7, 10, (x, y) => [x * 30, y * 20, (x * y) % 256]))!;
    expect(img).toMatchObject({ width: 7, height: 10, channels: 4 });
    for (const [x, y] of [[0, 0], [6, 9], [3, 4], [5, 2]] as const) {
      expect([...img.pixels.subarray((y * 7 + x) * 4, (y * 7 + x) * 4 + 3)]).toEqual([x * 30, y * 20, (x * y) % 256]);
    }
  });

  it("ignores the status bar but sees a change below it", () => {
    const base = (x: number, y: number): [number, number, number] => [100, 100, 100 + (y > 50 ? 0 : 0)];
    const h = pngPixelHash(png(40, 100, base));
    expect(pngPixelHash(png(40, 100, (x, y) => (y < 5 ? [255, 0, 0] : base(x, y))))).toBe(h);
    expect(pngPixelHash(png(40, 100, (x, y) => (y > 40 && y < 70 ? [20, 20, 200] : base(x, y))))).not.toBe(h);
  });

  it("returns undefined for data that is not a supported PNG", () => {
    expect(pngPixelHash(new TextEncoder().encode("not a png"))).toBeUndefined();
    expect(coarsePixelHash({ width: 2, height: 2, channels: 3, pixels: Buffer.alloc(12) })).toHaveLength(64);
  });
});
