// Pair Smoke_Run captures with the Reference_Images of the same name (Req 19.3) and write
// a side-by-side report (report.html + report.css) into the shots directory.
//
// Usage: node scripts/compare-shots.mjs [shotsDir] [referenceDir]
//   shotsDir      defaults to $PHONE_HARNESS_SMOKE_SHOTS
//   referenceDir  defaults to $PHONE_HARNESS_REFERENCE_DIR (the design folder's img/)
// Exits 0 after writing the report, whatever the comparison found; 2 on bad arguments.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildReportHtml, decodePng, diffScore, pairShots, readPngHeader, REPORT_CSS } from "./compare-shots-lib.mjs";

function fail(message) {
  console.error(`compare-shots: ${message}`);
  console.error("usage: node scripts/compare-shots.mjs [shotsDir] [referenceDir]");
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log("usage: node scripts/compare-shots.mjs [shotsDir] [referenceDir]");
  process.exit(0);
}
if (args.length > 2) fail("too many arguments");
const shotsArg = args[0] ?? process.env.PHONE_HARNESS_SMOKE_SHOTS;
if (!shotsArg) fail("no shots directory (pass it or set PHONE_HARNESS_SMOKE_SHOTS)");
const shotsDir = resolve(shotsArg);
const referenceArg = args[1] ?? process.env.PHONE_HARNESS_REFERENCE_DIR;
if (!referenceArg) fail("no reference directory (pass it or set PHONE_HARNESS_REFERENCE_DIR)");
const referenceDir = resolve(referenceArg);
for (const [label, dir] of [["shots", shotsDir], ["reference", referenceDir]]) {
  let ok = false;
  try { ok = statSync(dir).isDirectory(); } catch { /* reported below */ }
  if (!ok) fail(`${label} directory not found: ${dir}`);
}

const { pairs, missingReference, missingCapture } = pairShots(readdirSync(shotsDir), readdirSync(referenceDir));

const read = (dir, name) => readFileSync(join(dir, name));
const captureSrc = (name) => encodeURIComponent(name);
const referenceSrc = (name) => pathToFileURL(join(referenceDir, name)).href;

const pairRows = pairs.map((name) => {
  const cap = read(shotsDir, name);
  const ref = read(referenceDir, name);
  const a = decodePng(cap);
  const b = decodePng(ref);
  return {
    name,
    captureSrc: captureSrc(name),
    referenceSrc: referenceSrc(name),
    captureSize: readPngHeader(cap),
    referenceSize: readPngHeader(ref),
    score: a && b ? diffScore(a, b) : null,
  };
});

const report = {
  shotsDir,
  referenceDir,
  pairs: pairRows,
  missingReference: missingReference.map((name) => ({
    name, captureSrc: captureSrc(name), captureSize: readPngHeader(read(shotsDir, name)),
  })),
  missingCapture: missingCapture.map((name) => ({
    name, referenceSrc: referenceSrc(name), referenceSize: readPngHeader(read(referenceDir, name)),
  })),
};

writeFileSync(join(shotsDir, "report.html"), buildReportHtml(report));
writeFileSync(join(shotsDir, "report.css"), REPORT_CSS);

const size = (d) => (d ? `${d.width}x${d.height}` : "?");
console.log(`Pairs (${pairRows.length}):`);
for (const p of pairRows) {
  const score = p.score === null ? "n/a" : p.score;
  console.log(`  ${p.name}  capture ${size(p.captureSize)}  reference ${size(p.referenceSize)}  difference ${score}`);
}
console.log(`Captures with no reference (${report.missingReference.length}):`);
for (const m of report.missingReference) console.log(`  ${m.name}  ${size(m.captureSize)}`);
console.log(`References with no capture (${report.missingCapture.length}):`);
for (const m of report.missingCapture) console.log(`  ${m.name}  ${size(m.referenceSize)}`);
console.log(`Report: ${join(shotsDir, "report.html")}`);
