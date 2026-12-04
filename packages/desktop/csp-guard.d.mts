// Types for packages/desktop/csp-guard.mjs (used by test/csp-guard.test.ts).
export function checkHtml(html: string): string[];
export function checkCss(css: string): string[];
export function checkJs(js: string): string[];
export function checkSource(source: string): string[];
export function guardRenderer(dirs: { outDir: string; srcDir?: string }): Promise<string[]>;
