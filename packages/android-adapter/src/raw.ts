/**
 * Raw `screencap` (no -p) decoding and a minimal PNG encoder. Raw capture is about
 * twice as fast as `screencap -p` on the tested Samsung (0.6 s vs 1.1 s), and its
 * pixel hash tells whether the screen changed without a slow UI dump.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export interface RawFrame {
  readonly width: number;
  readonly height: number;
  /** RGBA, 4 bytes per pixel, row-major. */
  readonly rgba: Buffer;
}

/**
 * Raw output is a header (width, height, format as little-endian uint32, plus a
 * color-space word on Android 12+) followed by RGBA pixels. The header length is
 * whatever is left after width*height*4 bytes.
 */
export function parseRawScreencap(buf: Buffer): RawFrame | null {
  if (buf.length < 16) return null;
  const width = buf.readUInt32LE(0);
  const height = buf.readUInt32LE(4);
  const format = buf.readUInt32LE(8);
  // PIXEL_FORMAT_RGBA_8888 = 1, RGBX_8888 = 2. Others are not handled.
  if (width <= 0 || height <= 0 || width > 10_000 || height > 10_000 || (format !== 1 && format !== 2)) return null;
  const pixels = width * height * 4;
  const header = buf.length - pixels;
  if (header !== 12 && header !== 16) return null;
  return { width, height, rgba: buf.subarray(header) };
}

export function hashPixels(f: RawFrame): string {
  return createHash("sha256").update(f.rgba).digest("hex");
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encodes RGBA pixels as an opaque RGB PNG (the screen has no transparency). */
export function encodePng(f: RawFrame, level = 3): Buffer {
  const { width, height, rgba } = f;
  const stride = width * 3 + 1;
  const scan = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    scan[row] = 0; // filter: none
    let src = y * width * 4;
    let dst = row + 1;
    for (let x = 0; x < width; x++) {
      scan[dst++] = rgba[src]!;
      scan[dst++] = rgba[src + 1]!;
      scan[dst++] = rgba[src + 2]!;
      src += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(scan, { level })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
