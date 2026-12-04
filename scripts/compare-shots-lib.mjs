// Helpers for scripts/compare-shots.mjs: pair Smoke_Run captures with Reference_Images
// (Req 19.3), read PNG sizes, compute a rough difference score and build the HTML report.
// Node built-ins only (zlib for PNG inflate); no third-party dependencies.
import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** References whose name starts with this prefix show the old app and are not compared. */
export const IGNORED_REFERENCE_PREFIX = "now-";

/**
 * Read width/height from a PNG's IHDR chunk. Returns null when the buffer is not a PNG.
 * @param {Uint8Array} buf
 * @returns {{ width: number, height: number, bitDepth: number, colorType: number, interlace: number } | null}
 */
export function readPngHeader(buf) {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < 33 || !b.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (b.toString("latin1", 12, 16) !== "IHDR") return null;
  return {
    width: b.readUInt32BE(16),
    height: b.readUInt32BE(20),
    bitDepth: b[24],
    colorType: b[25],
    interlace: b[28],
  };
}

/**
 * Pair capture file names with reference file names by exact name.
 * Only `.png` names count; references starting with `now-` are ignored.
 * @param {string[]} captures
 * @param {string[]} references
 * @returns {{ pairs: string[], missingReference: string[], missingCapture: string[] }}
 */
export function pairShots(captures, references) {
  const isPng = (n) => n.toLowerCase().endsWith(".png");
  const caps = new Set(captures.filter(isPng));
  const refs = new Set(references.filter((n) => isPng(n) && !n.startsWith(IGNORED_REFERENCE_PREFIX)));
  const sort = (a) => [...a].sort();
  return {
    pairs: sort([...caps].filter((n) => refs.has(n))),
    missingReference: sort([...caps].filter((n) => !refs.has(n))),
    missingCapture: sort([...refs].filter((n) => !caps.has(n))),
  };
}

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decode an 8-bit, non-interlaced grayscale/RGB/RGBA PNG into RGBA pixels.
 * Returns null for formats outside that set (palette, 16-bit, interlaced).
 * @param {Uint8Array} buf
 * @returns {{ width: number, height: number, rgba: Uint8Array } | null}
 */
export function decodePng(buf) {
  const head = readPngHeader(buf);
  if (!head || head.bitDepth !== 8 || head.interlace !== 0) return null;
  const ch = CHANNELS[head.colorType];
  if (!ch) return null;
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const idat = [];
  for (let off = 8; off + 8 <= b.length; ) {
    const len = b.readUInt32BE(off);
    const type = b.toString("latin1", off + 4, off + 8);
    if (type === "IDAT") idat.push(b.subarray(off + 8, off + 8 + len));
    if (type === "IEND") break;
    off += 12 + len;
  }
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const { width, height } = head;
  const stride = width * ch;
  if (raw.length < height * (stride + 1)) return null;
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x];
      const a = x >= ch ? px[dst + x - ch] : 0;
      const up = y > 0 ? px[dst - stride + x] : 0;
      const c = y > 0 && x >= ch ? px[dst - stride + x - ch] : 0;
      let out;
      switch (filter) {
        case 0: out = v; break;
        case 1: out = v + a; break;
        case 2: out = v + up; break;
        case 3: out = v + ((a + up) >> 1); break;
        case 4: out = v + paeth(a, up, c); break;
        default: return null;
      }
      px[dst + x] = out & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += ch) {
    const o = i * 4;
    if (ch === 1 || ch === 2) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = px[j];
      rgba[o + 3] = ch === 2 ? px[j + 1] : 255;
    } else {
      rgba[o] = px[j];
      rgba[o + 1] = px[j + 1];
      rgba[o + 2] = px[j + 2];
      rgba[o + 3] = ch === 4 ? px[j + 3] : 255;
    }
  }
  return { width, height, rgba };
}

/** Box-downsample decoded RGBA to a size×size RGB grid (alpha composited on black). */
function thumbnail(img, size) {
  const out = new Float64Array(size * size * 3);
  const counts = new Float64Array(size * size);
  for (let y = 0; y < img.height; y++) {
    const ty = Math.min(size - 1, Math.floor((y * size) / img.height));
    for (let x = 0; x < img.width; x++) {
      const tx = Math.min(size - 1, Math.floor((x * size) / img.width));
      const i = (y * img.width + x) * 4;
      const t = ty * size + tx;
      const alpha = img.rgba[i + 3] / 255;
      out[t * 3] += img.rgba[i] * alpha;
      out[t * 3 + 1] += img.rgba[i + 1] * alpha;
      out[t * 3 + 2] += img.rgba[i + 2] * alpha;
      counts[t]++;
    }
  }
  for (let t = 0; t < size * size; t++) {
    const n = counts[t] || 1;
    out[t * 3] /= n;
    out[t * 3 + 1] /= n;
    out[t * 3 + 2] /= n;
  }
  return out;
}

/**
 * Rough difference score from 0 (same) to 100 (opposite): mean absolute RGB difference of
 * both images scaled to a common size×size grid. Tolerates different dimensions; meant
 * to rank pairs for review, not as a pass/fail gate.
 * @returns {number}
 */
export function diffScore(a, b, size = 64) {
  const ta = thumbnail(a, size);
  const tb = thumbnail(b, size);
  let sum = 0;
  for (let i = 0; i < ta.length; i++) sum += Math.abs(ta[i] - tb[i]);
  return Math.round((sum / ta.length / 255) * 1000) / 10;
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const dims = (d) => (d ? `${d.width}×${d.height}` : "not a PNG");

/**
 * Build the side-by-side report HTML. Image sources are given ready to use
 * (relative path for captures, file:// URL for references).
 * @param {{
 *   shotsDir: string, referenceDir: string,
 *   pairs: { name: string, captureSrc: string, referenceSrc: string,
 *            captureSize: object|null, referenceSize: object|null, score: number|null }[],
 *   missingReference: { name: string, captureSrc: string, captureSize: object|null }[],
 *   missingCapture: { name: string, referenceSrc: string, referenceSize: object|null }[],
 * }} r
 * @returns {string}
 */
export function buildReportHtml(r) {
  const pairRows = r.pairs
    .map((p) => {
      const mismatch = p.captureSize && p.referenceSize &&
        (p.captureSize.width !== p.referenceSize.width || p.captureSize.height !== p.referenceSize.height);
      const score = p.score === null ? "n/a" : `${p.score}`;
      return `<section class="pair${mismatch ? " size-mismatch" : ""}">
  <h2>${escapeHtml(p.name)} <span class="score">difference ${score}</span></h2>
  <div class="sides">
    <figure><figcaption>Capture · ${dims(p.captureSize)}</figcaption><img src="${escapeHtml(p.captureSrc)}" alt="capture ${escapeHtml(p.name)}"></figure>
    <figure><figcaption>Reference · ${dims(p.referenceSize)}</figcaption><img src="${escapeHtml(p.referenceSrc)}" alt="reference ${escapeHtml(p.name)}"></figure>
  </div>
</section>`;
    })
    .join("\n");
  const single = (items, kind, srcKey, sizeKey) =>
    items.length === 0
      ? `<p class="none">None.</p>`
      : `<div class="singles">${items
          .map((i) => `<figure><figcaption>${escapeHtml(i.name)} · ${dims(i[sizeKey])}</figcaption><img src="${escapeHtml(i[srcKey])}" alt="${kind} ${escapeHtml(i.name)}"></figure>`)
          .join("\n")}</div>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Screenshot comparison</title>
<link rel="stylesheet" href="report.css">
</head>
<body>
<header>
  <h1>Screenshot comparison</h1>
  <p>Captures: <code>${escapeHtml(r.shotsDir)}</code><br>References: <code>${escapeHtml(r.referenceDir)}</code></p>
  <p>${r.pairs.length} pairs · ${r.missingReference.length} captures without a reference · ${r.missingCapture.length} references without a capture. Difference is 0–100 on a 64×64 downsample (lower is closer).</p>
</header>
<main>
<h2 class="group">Pairs</h2>
${r.pairs.length ? pairRows : `<p class="none">None.</p>`}
<h2 class="group">Captures with no reference</h2>
${single(r.missingReference, "capture", "captureSrc", "captureSize")}
<h2 class="group">References with no capture</h2>
${single(r.missingCapture, "reference", "referenceSrc", "referenceSize")}
</main>
</body>
</html>
`;
}

export const REPORT_CSS = `body { margin: 0; font: 14px/1.4 system-ui, sans-serif; background: #111; color: #ddd; }
header, main { padding: 16px 24px; }
h1 { margin: 0 0 8px; font-size: 20px; }
h2.group { margin: 32px 0 12px; font-size: 16px; border-bottom: 1px solid #333; padding-bottom: 4px; }
code { color: #9cf; }
.pair { margin-bottom: 32px; }
.pair h2 { font-size: 15px; margin: 0 0 8px; }
.pair.size-mismatch h2::after { content: " · size mismatch"; color: #f96; font-weight: normal; }
.score { color: #999; font-weight: normal; font-size: 13px; margin-left: 8px; }
.sides { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.singles { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; }
figure { margin: 0; }
figcaption { font-size: 12px; color: #aaa; margin-bottom: 4px; }
img { display: block; max-width: 100%; height: auto; border: 1px solid #333; background: #000; }
.none { color: #777; }
`;
