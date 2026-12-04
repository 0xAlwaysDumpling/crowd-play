// scripts/compare-shots-lib.mjs: capture/reference pairing, PNG IHDR parsing and the
// rough difference score behind the screenshot-comparison report (Req 19.3).
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReportHtml, decodePng, diffScore, pairShots, readPngHeader } from "../scripts/compare-shots-lib.mjs";

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  // CRC is not checked by the parser, so a zero CRC keeps the fixture small.
  return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
}

/** Solid-colour 8-bit RGB PNG; rows use filter `filter` (0 none, 1 sub, 2 up). */
function solidPng(width: number, height: number, rgb: [number, number, number], filter = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(filter);
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        const v = rgb[c]!;
        if (filter === 1) rows.push(x === 0 ? v : 0);
        else if (filter === 2) rows.push(y === 0 ? v : 0);
        else rows.push(v);
      }
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("pairShots", () => {
  it("pairs same-named PNGs and reports both kinds of missing file, ignoring now-* references", () => {
    const r = pairShots(
      ["live-1440.png", "v-m-chat.png", "report.html", "s1-device.png"],
      ["live-1440.png", "s1-device.png", "settings-1440.png", "now-live.png", "notes.txt"],
    );
    expect(r).toEqual({
      pairs: ["live-1440.png", "s1-device.png"],
      missingReference: ["v-m-chat.png"],
      missingCapture: ["settings-1440.png"],
    });
  });

  it("partitions captures and references without overlap", () => {
    const name = fc.constantFrom("a", "b", "c", "now-a", "d").map((n) => `${n}.png`);
    fc.assert(
      fc.property(fc.array(name), fc.array(name), (caps, refs) => {
        const r = pairShots(caps, refs);
        const capSet = new Set(caps);
        const refSet = new Set(refs.filter((n) => !n.startsWith("now-")));
        expect(new Set([...r.pairs, ...r.missingReference])).toEqual(capSet);
        expect(new Set([...r.pairs, ...r.missingCapture])).toEqual(refSet);
        expect(r.missingReference.some((n) => refSet.has(n))).toBe(false);
        expect(r.missingCapture.some((n) => capSet.has(n))).toBe(false);
      }),
    );
  });
});

describe("readPngHeader", () => {
  it("reads width and height from IHDR", () => {
    expect(readPngHeader(solidPng(7, 3, [0, 0, 0]))).toMatchObject({ width: 7, height: 3, bitDepth: 8, colorType: 2 });
  });

  it("returns null for non-PNG data", () => {
    expect(readPngHeader(Buffer.from("not a png at all, just some text bytes"))).toBeNull();
    expect(readPngHeader(Buffer.alloc(4))).toBeNull();
  });

  it("matches a real Reference_Image size when the design folder is present", () => {
    const dir = process.env.PHONE_HARNESS_REFERENCE_DIR;
    if (!dir) return;
    let buf: Buffer;
    try {
      buf = readFileSync(join(dir, "live-1000.png"));
    } catch {
      return;
    }
    expect(readPngHeader(buf)).toMatchObject({ width: 1000, height: 700 });
  });
});

describe("decodePng and diffScore", () => {
  it("decodes filtered rows to the same pixels", () => {
    for (const filter of [0, 1, 2]) {
      const img = decodePng(solidPng(4, 4, [10, 200, 30], filter));
      expect(img).not.toBeNull();
      expect(Array.from(img!.rgba.subarray(-4))).toEqual([10, 200, 30, 255]);
    }
  });

  it("scores identical images 0 and black against white 100, across sizes", () => {
    const black = decodePng(solidPng(8, 8, [0, 0, 0]))!;
    const white = decodePng(solidPng(16, 12, [255, 255, 255]))!;
    expect(diffScore(black, decodePng(solidPng(20, 20, [0, 0, 0]))!, 8)).toBe(0);
    expect(diffScore(black, white, 8)).toBe(100);
  });
});

describe("buildReportHtml", () => {
  it("links report.css, escapes names and shows both sizes", () => {
    const html = buildReportHtml({
      shotsDir: "/tmp/shots",
      referenceDir: "/ref",
      pairs: [{ name: "a<b>.png", captureSrc: "a.png", referenceSrc: "file:///ref/a.png", captureSize: { width: 10, height: 5 }, referenceSize: { width: 10, height: 6 }, score: 1.5 }],
      missingReference: [],
      missingCapture: [{ name: "x.png", referenceSrc: "file:///ref/x.png", referenceSize: { width: 3, height: 4 } }],
    });
    expect(html).toContain('href="report.css"');
    expect(html).toContain("a&lt;b&gt;.png");
    expect(html).toContain("10×5");
    expect(html).toContain("10×6");
    expect(html).toContain("size-mismatch");
    expect(html).not.toMatch(/style=/);
  });
});
