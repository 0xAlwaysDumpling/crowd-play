/**
 * Static pages the Room server sends without the Viewer app (Requirement 3.3). The
 * Viewer itself is the React app in packages/viewer, served from its build output.
 * Colors and type follow the Host app, in light or dark by OS setting.
 */

const TOKENS = `:root{color-scheme:dark;--background:oklch(0.141 0.005 285.823);--foreground:oklch(0.985 0 0);--muted-foreground:oklch(0.705 0.015 286.067);--border:oklch(0.274 0.006 286.033)}
@media (prefers-color-scheme: light){:root{color-scheme:light;--background:oklch(1 0 0);--foreground:oklch(0.141 0.005 285.823);--muted-foreground:oklch(0.552 0.016 285.938);--border:oklch(0.92 0.004 286.32)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--background);color:var(--foreground);font:14px/20px ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{min-height:100vh;display:grid;place-items:center;padding:24px}
.card{max-width:420px;border:1px solid var(--border);border-radius:14px;padding:24px;text-align:center}
h1{font-size:18px;line-height:28px;font-weight:500;margin:0 0 6px}p{margin:0;color:var(--muted-foreground)}`;

const page = (title: string, body: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
${TOKENS}
</style></head><body><main><div class="card"><h1>${title}</h1><p>${body}</p></div></main></body></html>`;

export const UNAVAILABLE_HTML = page("This room is not available", "The link may have expired, or the host ended the room.");

/** Shown when the Viewer app build is missing, so the Host sees why friends get no page. */
export const VIEWER_MISSING_HTML = page("The room page is not ready", "The host needs to rebuild the app (npm run build:viewer).");
