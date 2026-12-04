// packages/desktop/csp-guard.mjs: the post-build check that keeps the Host renderer within
// `script-src 'self'; style-src 'self'` and free of inline styles (Req 1.4, 1.5).
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCss, checkHtml, checkJs, checkSource, guardRenderer } from "../packages/desktop/csp-guard.mjs";
import * as fromBuild from "../packages/desktop/build.mjs";

const desktopDir = fileURLToPath(new URL("../packages/desktop/", import.meta.url));
const distRenderer = join(desktopDir, "dist", "renderer");
const rendererSrc = join(desktopDir, "renderer", "src");

const GOOD_HTML = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'">
<link rel="stylesheet" href="./assets/index.css">
<script type="module" src="./assets/index.js"></script>
<!-- <script>alert(1)</script> style="x" onclick="y" -->
</head><body><div id="root" class="min-h-screen"></div></body></html>`;

describe("checkHtml", () => {
  it("accepts external scripts and stylesheets, ignoring comments", () => {
    expect(checkHtml(GOOD_HTML)).toEqual([]);
  });
  it.each([
    ["<script>console.log(1)</script>", "inline <script> body"],
    ["<script></script>", "<script> without src"],
    ["<style>body{color:red}</style>", "inline <style> element"],
    ['<div style="color:red"></div>', "style= attribute"],
    ['<button onclick="go()">x</button>', "inline event handler onclick="],
    ['<a href="javascript:void(0)">x</a>', "javascript: URL"],
  ])("rejects %s", (html, reason) => {
    const v = checkHtml(html);
    expect(v.length).toBeGreaterThan(0);
    expect(v.some((x) => x.startsWith(reason))).toBe(true);
  });
});

describe("checkCss", () => {
  it("accepts local url() and @import", () => {
    expect(checkCss('@import "./base.css"; .a{background:url(./img.png)} .b{src:url("data:font/woff2;base64,AA")}')).toEqual([]);
  });
  it("rejects remote loads", () => {
    expect(checkCss('@import url("https://fonts.example.com/x.css");')).toContain("remote @import");
    expect(checkCss(".a{background:url(//cdn.example.com/a.png)}")).toContain("remote url()");
  });
});

describe("checkJs", () => {
  it("accepts ordinary bundled code", () => {
    expect(checkJs("const evaluate=(x)=>x;function retrieval(){return evaluate(1)}")).toEqual([]);
  });
  it("rejects eval and new Function", () => {
    expect(checkJs("eval('1+1')")).toEqual(["eval() call"]);
    expect(checkJs("const f = new Function('return 1')")).toEqual(["new Function() call"]);
  });
});

describe("checkSource", () => {
  it("accepts className-only JSX", () => {
    expect(checkSource('export const A = () => <div className="p-2" data-style="x" />;')).toEqual([]);
  });
  it("rejects the style prop and dangerouslySetInnerHTML", () => {
    expect(checkSource("const A = () => <div style={{ color: 'red' }} />;")).toEqual(["JSX style prop"]);
    expect(checkSource("<div dangerouslySetInnerHTML={{ __html: x }} />")).toEqual(["dangerouslySetInnerHTML"]);
  });
});

describe("guardRenderer", () => {
  it("is re-exported by build.mjs", () => {
    expect(fromBuild.guardRenderer).toBe(guardRenderer);
  });

  it("reports violations as <file>: <reason> and skips test files", async () => {
    const root = await mkdtemp(join(tmpdir(), "csp-guard-"));
    try {
      const out = join(root, "out");
      const src = join(root, "src");
      await mkdir(join(out, "assets"), { recursive: true });
      await mkdir(src, { recursive: true });
      await writeFile(join(out, "index.html"), GOOD_HTML);
      await writeFile(join(out, "assets", "index.js"), "console.log(1)");
      await writeFile(join(out, "assets", "bad.js"), "eval('x')");
      await writeFile(join(out, "assets", "logo.svg"), '<svg style="x"></svg>');
      await writeFile(join(src, "App.tsx"), "export const A = () => <p style={{}} />;");
      await writeFile(join(src, "App.test.tsx"), "render(<p style={{}} />);");
      const v = await guardRenderer({ outDir: out, srcDir: src });
      expect(v.sort()).toEqual(["App.tsx: JSX style prop", join("assets", "bad.js") + ": eval() call"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync(distRenderer))("finds no violations in the real dist/renderer build", async () => {
    expect(await guardRenderer({ outDir: distRenderer, srcDir: rendererSrc })).toEqual([]);
  });
});
