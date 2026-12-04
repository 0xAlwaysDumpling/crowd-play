/**
 * OpenCode Zen, OpenRouter, and local models. All three run through the installed
 * OpenCode CLI; Zen and OpenRouter use the Host's API key, local models use a
 * server on this Mac.
 */
export type OpenCodeProvider = "opencode" | "openrouter" | "local";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** Used when the Host leaves Model empty. Both accept images. */
export const DEFAULT_MODEL: Record<"opencode" | "openrouter", string> = { opencode: "claude-haiku-4-5", openrouter: "openrouter/auto" };

/** Sends a tiny test request (may cost a fraction of a cent). */
export async function validateZenKey(key: string, request: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const r = await request("https://opencode.ai/zen/v1/messages", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 1, messages: [{ role: "user", content: "Reply OK." }] }),
    });
    if (r.status === 401) return "Invalid OpenCode Zen API key.";
    if (r.status === 403) return "This key cannot access the validation model. Check your Zen workspace permissions.";
    if (r.status === 402) return "Check your OpenCode Zen billing or credits.";
    if (r.status === 429) return "OpenCode Zen is rate limited or out of quota. Check your limits and retry.";
    if (!r.ok) return "OpenCode Zen could not complete validation. Please retry.";
    const data = (await r.json()) as { type?: string; content?: { type?: string; text?: string }[] };
    if (data.type !== "message" || !Array.isArray(data.content) || !data.content.some((p) => p?.type === "text" && typeof p.text === "string" && p.text.length > 0)) {
      return "OpenCode Zen returned an unexpected response. Please retry.";
    }
    return undefined;
  } catch {
    return "Could not reach OpenCode Zen. Check your network and retry.";
  }
}

/** Reads the key's limits; makes no inference request and costs nothing. */
export async function validateOpenRouterKey(key: string, request: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const r = await request(OPENROUTER_BASE_URL + "/key", { redirect: "error", signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${key}` } });
    if (r.status === 401) return "Invalid OpenRouter API key.";
    if (r.status === 402) return "Check your OpenRouter credits.";
    if (r.status === 429) return "OpenRouter is rate limiting this key. Retry shortly.";
    if (!r.ok) return "OpenRouter could not validate the key. Please retry.";
    const data = (await r.json()) as { data?: unknown };
    if (!data || typeof data.data !== "object" || data.data === null) return "OpenRouter returned an unexpected response. Please retry.";
    return undefined;
  } catch {
    return "Could not reach OpenRouter. Check your network and retry.";
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Only servers on this Mac: the screenshot and instruction are sent there. */
export function normalizeLocalBaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 300) return undefined;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (!["http:", "https:"].includes(url.protocol) || !LOOPBACK.has(url.hostname) || url.username || url.password || url.search || url.hash) return undefined;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host}${path || "/v1"}`;
}

export async function listLocalModels(baseUrl: string, request: typeof fetch = fetch): Promise<string[]> {
  const r = await request(baseUrl + "/models", { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("Model list unavailable");
  const text = await r.text();
  if (text.length > 1024 * 1024) throw new Error("Model list too large");
  const data = (JSON.parse(text) as { data?: { id?: unknown }[] }).data ?? [];
  return data.map((m) => m?.id).filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:@-]{0,199}$/.test(id));
}

export interface OpenCodeTarget {
  readonly provider: OpenCodeProvider;
  readonly model: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
}

/** OPENCODE_CONFIG_CONTENT for one planning call: every tool denied, no plugins or MCP. */
export function opencodePlanConfig(system: string, t: OpenCodeTarget): Record<string, unknown> {
  const providerID = t.provider === "opencode" ? "opencode" : t.provider;
  const provider =
    t.provider === "opencode"
      ? { opencode: { options: { apiKey: "{env:PH_PROVIDER_KEY}" } } }
      : {
          [providerID]: {
            npm: "@ai-sdk/openai-compatible",
            name: t.provider === "openrouter" ? "OpenRouter" : "Local",
            options: { baseURL: t.provider === "openrouter" ? OPENROUTER_BASE_URL : t.baseUrl, apiKey: t.provider === "openrouter" ? "{env:PH_PROVIDER_KEY}" : "phone-harness-local" },
            models: { [t.model]: { name: t.model, attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } },
          },
        };
  return {
    autoupdate: false,
    share: "disabled",
    snapshot: false,
    plugin: [],
    enabled_providers: [providerID],
    provider,
    permission: { "*": "deny" },
    default_agent: "phoneharness",
    agent: {
      phoneharness: { mode: "primary", prompt: system, steps: 3, permission: { "*": "deny" } },
      general: { disable: true },
      explore: { disable: true },
      title: { disable: true },
    },
    compaction: { auto: false, prune: false },
    mcp: {},
  };
}

export const OPENCODE_ENV = {
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
  OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOCOMPACT: "1",
  OPENCODE_DISABLE_PRUNE: "1",
};
