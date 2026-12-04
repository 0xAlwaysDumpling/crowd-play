/**
 * Coarse pixel fingerprint of a PNG screenshot, used to tell whether the screen
 * changed when the UI tree cannot (iOS 27: Control Center is drawn outside the tree
 * WDA reads, so the tree is byte-identical with it open or closed).
 *
 * Samples a grid of pixels below the status bar and quantizes them, so it ignores the
 * clock and tiny rendering noise but catches any real change on screen.
 */
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

/** Prefix that marks a pixel hash taken from a live-screen frame rather than a screenshot. */
export const FRAME_PIXEL_HASH_PREFIX = "frame:";

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  /** Bytes per pixel: 3 (RGB) or 4 (RGBA). */
  readonly channels: 3 | 4;
  readonly pixels: Buffer;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Decodes 8-bit, non-interlaced RGB or RGBA PNGs. Returns null for anything else. */
export function decodePng(png: Uint8Array): DecodedImage | null {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let channels: 3 | 4 | 0 = 0;
  const idat: Buffer[] = [];
  for (let off = 8; off + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const depth = data[8];
      const color = data[9];
      const interlace = data[12];
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) return null;
      channels = color === 2 ? 3 : 4;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (!width || !height || !channels || width > 10_000 || height > 10_000) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[dst + x - channels]! : 0;
      const b = y > 0 ? out[prev + x]! : 0;
      const c = x >= channels && y > 0 ? out[prev + x - channels]! : 0;
      const v = raw[src + x]!;
      let r: number;
      switch (filter) {
        case 0: r = v; break;
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: return null;
      }
      out[dst + x] = r & 0xff;
    }
  }
  return { width, height, channels, pixels: out };
}

/** Fraction of the top of the screen left out: the status bar (clock, battery). */
export const STATUS_BAR_FRACTION = 0.07;

/** Grid-sampled, quantized hash of the screen below the status bar. */
export function coarsePixelHash(img: DecodedImage, cols = 48, rows = 96): string {
  const top = Math.floor(img.height * STATUS_BAR_FRACTION);
  const usable = img.height - top;
  const samples = Buffer.alloc(cols * rows * 3);
  let i = 0;
  for (let gy = 0; gy < rows; gy++) {
    const y = top + Math.floor(((gy + 0.5) * usable) / rows);
    for (let gx = 0; gx < cols; gx++) {
      const x = Math.floor(((gx + 0.5) * img.width) / cols);
      const o = (y * img.width + x) * img.channels;
      // Keep the top 3 bits of each channel: ignores rendering noise, not real change.
      samples[i++] = img.pixels[o]! >> 5;
      samples[i++] = img.pixels[o + 1]! >> 5;
      samples[i++] = img.pixels[o + 2]! >> 5;
    }
  }
  return createHash("sha256").update(samples).digest("hex");
}

export function pngPixelHash(png: Uint8Array): string | undefined {
  const img = decodePng(png);
  return img ? coarsePixelHash(img) : undefined;
}
