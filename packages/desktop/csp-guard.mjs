// CSP guard for the Host renderer build (Req 1.4, 1.5). The window runs under
// `script-src 'self'; style-src 'self'`, so the emitted files must carry no inline script,
// no inline style and no inline event handler, and our React source must never use the
// `style` prop or `dangerouslySetInnerHTML`. build.mjs runs this after the Vite build and
// fails on any violation.
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";

/**
 * Checks one emitted HTML document. Returns human-readable violations (empty when clean).
 * @param {string} html
 * @returns {string[]}
 */
export function checkHtml(html) {
  const violations = [];
  // Comments may mention tags or attributes without being markup.
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const m of markup.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (m[2].trim() !== "") violations.push("inline <script> body");
    else if (!/\bsrc\s*=/i.test(m[1])) violations.push("<script> without src");
  }
  if (/<style\b/i.test(markup)) violations.push("inline <style> element");
  for (const tag of markup.matchAll(/<[a-z][^>]*>/gi)) {
    if (/\sstyle\s*=/i.test(tag[0])) violations.push(`style= attribute: ${tag[0].slice(0, 80)}`);
    const handler = tag[0].match(/\s(on[a-z]+)\s*=/i);
    if (handler) violations.push(`inline event handler ${handler[1]}=`);
    if (/=\s*["']?\s*javascript:/i.test(tag[0])) violations.push("javascript: URL");
  }
  return violations;
}

/**
 * Checks one emitted stylesheet: style-src 'self' / font-src 'self' block remote loads.
 * @param {string} css
 * @returns {string[]}
 */
export function checkCss(css) {
  const violations = [];
  if (/@import\s+(url\()?\s*["']?(https?:)?\/\//i.test(css)) violations.push("remote @import");
  if (/url\(\s*["']?(https?:)?\/\//i.test(css)) violations.push("remote url()");
  return violations;
}

/**
 * Checks one emitted script: the CSP has no 'unsafe-eval'.
 * @param {string} js
 * @returns {string[]}
 */
export function checkJs(js) {
  const violations = [];
  if (/\beval\s*\(/.test(js)) violations.push("eval() call");
  if (/\bnew\s+Function\s*\(/.test(js)) violations.push("new Function() call");
  return violations;
}

/**
 * Checks one of our React source files for the `style` prop or `dangerouslySetInnerHTML`.
 * @param {string} source
 * @returns {string[]}
 */
export function checkSource(source) {
  const violations = [];
  if (/(^|[\s{(])style\s*=\s*\{/m.test(source)) violations.push("JSX style prop");
  if (/\bdangerouslySetInnerHTML\b/.test(source)) violations.push("dangerouslySetInnerHTML");
  return violations;
}

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(path)));
    else out.push(path);
  }
  return out;
}

/**
 * Scans the built renderer directory (HTML/JS/CSS) and our renderer source directory.
 * Test files in the source tree are skipped: they never ship.
 * @param {{ outDir: string, srcDir?: string }} dirs
 * @returns {Promise<string[]>} violations as "<file>: <reason>"
 */
export async function guardRenderer({ outDir, srcDir }) {
  const checks = { ".html": checkHtml, ".css": checkCss, ".js": checkJs, ".mjs": checkJs };
  const violations = [];
  for (const file of await listFiles(outDir)) {
    const check = checks[extname(file)];
    if (!check) continue;
    for (const v of check(await readFile(file, "utf8"))) violations.push(`${relative(outDir, file)}: ${v}`);
  }
  if (srcDir) {
    for (const file of await listFiles(srcDir)) {
      if (!/\.(tsx|jsx|ts|js)$/.test(file) || /\.test\.[tj]sx?$/.test(file)) continue;
      for (const v of checkSource(await readFile(file, "utf8"))) violations.push(`${relative(srcDir, file)}: ${v}`);
    }
  }
  return violations;
}
