/**
 * Optional AI gateway (Requirements 10.1 to 10.5, 6.5). Off by default. The Host either
 * connects an AI account with "Connect your AI" (ChatGPT, Claude, Antigravity, Grok,
 * OpenCode Zen, OpenRouter, or a local model; see subscription-login.ts) or brings an
 * Anthropic or OpenAI API key; both are kept in the CredentialStore. Screen content is sent only
 * for Agent_Tasks, only while AI is enabled and agent tasks are allowed. The AI plans
 * one concrete control; that control then goes through the same pipeline as any other
 * action (policy, observation, proof).
 */
import type { Observation } from "@phone-harness/adapter-contract";
import type { ActionParameters, AgentPlanner, Settings } from "@phone-harness/core";
import { AI_ACTION_KINDS, type AiActionKind, MAX_TEXT_LENGTH, foregroundApp } from "@phone-harness/core";
import { AI_SUBSCRIPTIONS, type AiSubscriptionId } from "./cli.js";
import type { SubscriptionSecrets } from "./subscription-login.js";
import {
  type AcpPlanResult,
  type CodexPlanResult,
  type PlanRequest,
  runAcpPlan,
  runClaudePlan,
  runCodexPlan,
  runOpenCodePlan,
} from "./subscription-runtime.js";

/** Accounts from "Connect your AI", plus "anthropic" and "openai" API keys. */
export const AI_PROVIDERS = [...AI_SUBSCRIPTIONS, "anthropic", "openai"] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];
export const isSubscription = (p: AiProviderId): p is AiSubscriptionId => (AI_SUBSCRIPTIONS as readonly string[]).includes(p);

/** How subscription plans are run; the defaults spawn the real CLIs. */
export interface SubscriptionRunners {
  readonly secrets: SubscriptionSecrets;
  /** Parent directory for per-call private homes. */
  readonly root: string;
  readonly claude?: (credential: string, req: PlanRequest) => Promise<string>;
  readonly codex?: (credential: string, req: PlanRequest) => Promise<CodexPlanResult>;
  readonly acp?: (provider: "grok" | "antigravity", credential: string, req: PlanRequest) => Promise<AcpPlanResult>;
  readonly opencode?: (provider: "opencode" | "openrouter" | "local", credential: string, req: PlanRequest) => Promise<string>;
}

export interface AiConfig {
  readonly provider: AiProviderId;
  readonly model: string;
}

export interface SecretSource {
  get(kind: "ai-provider", providerId: string): Promise<string | null>;
}

type Control = Exclude<ActionParameters, { kind: "agent-task" }>;
type PlanResult = { ok: true; action: Control } | { ok: false; reason: string };

const SYSTEM_PROMPT = `You control a phone for a group of friends. You see one screenshot and the visible UI text.
Choose exactly ONE action that moves toward the user's instruction. Reply with JSON only, one of:
{"kind":"tap","x":<number>,"y":<number>}
{"kind":"swipe","fromX":<n>,"fromY":<n>,"toX":<n>,"toY":<n>}
{"kind":"text","value":"<text to type into the focused field>"}
{"kind":"none","reason":"<why no safe action exists>"}
Coordinates are in screen points, origin top-left. Never enter passwords, payment details, or confirm purchases or deletions.`;

/** Validates the model's reply against the screen. Anything unexpected becomes a refusal. */
export function parsePlan(text: string, screen: { width: number; height: number } | undefined): PlanResult {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json ?? "");
  } catch {
    return { ok: false, reason: "The AI did not return an action." };
  }
  const w = screen?.width ?? 10_000;
  const h = screen?.height ?? 10_000;
  const inX = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= w;
  const inY = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= h;
  switch (v.kind) {
    case "tap":
      return inX(v.x) && inY(v.y) ? { ok: true, action: { kind: "tap", point: { x: v.x, y: v.y } } } : { ok: false, reason: "The AI chose a position off the screen." };
    case "swipe":
      return inX(v.fromX) && inY(v.fromY) && inX(v.toX) && inY(v.toY)
        ? { ok: true, action: { kind: "swipe", from: { x: v.fromX, y: v.fromY }, to: { x: v.toX, y: v.toY }, durationMs: 300 } }
        : { ok: false, reason: "The AI chose a swipe off the screen." };
    case "text":
      return typeof v.value === "string" && v.value.length > 0 && v.value.length <= MAX_TEXT_LENGTH
        ? { ok: true, action: { kind: "text", value: v.value } }
        : { ok: false, reason: "The AI chose text that is not allowed." };
    case "none":
      return { ok: false, reason: typeof v.reason === "string" ? `The AI found no safe action: ${v.reason.slice(0, 200)}` : "The AI found no safe action." };
    default:
      return { ok: false, reason: "The AI did not return an action." };
  }
}

function detectMediaType(img: Uint8Array): "image/png" | "image/jpeg" {
  return img[0] === 0x89 && img[1] === 0x50 ? "image/png" : "image/jpeg";
}

export class AiGateway {
  private config: AiConfig | null = null;
  /** Told why a plan failed, for the Host's log only (friends see a generic reason). */
  onFailure: ((detail: string) => void) | null = null;
  /**
   * Makes the screenshot smaller before it is sent (a full-size iPhone PNG is megabytes,
   * which is slow, costly, and overflowed the Codex output limit when echoed back).
   */
  prepareImage: ((image: Uint8Array) => Uint8Array) | null = null;

  constructor(
    private readonly secrets: SecretSource,
    private readonly settings: () => Settings,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 60_000,
    private readonly subscriptions: SubscriptionRunners | null = null,
  ) {}

  /** A subscription may leave the model empty to use the CLI's default. */
  configure(config: AiConfig | null): void {
    if (config) {
      const okModel = config.model === "" ? isSubscription(config.provider) : /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(config.model);
      if (!AI_PROVIDERS.includes(config.provider) || !okModel) throw new Error("invalid AI provider settings");
    }
    this.config = config;
  }

  async isConfigured(): Promise<boolean> {
    return !!this.config && !!(await this.credential(this.config.provider));
  }

  private async credential(provider: AiProviderId): Promise<string | null> {
    if (!isSubscription(provider)) return this.secrets.get("ai-provider", provider);
    return this.subscriptions ? this.subscriptions.secrets.get(provider).catch(() => null) : null;
  }

  /** Requirement 10.4/10.5: true only while AI is on and agent tasks are allowed. */
  private sendingAllowed(): boolean {
    const s = this.settings();
    return s.aiEnabled && s.allowedActions.includes("agent-task");
  }

  /**
   * The planner the Coordinator uses, or null when no provider is configured or AI is
   * off. With null, the Coordinator rejects Agent_Tasks (Requirement 10.3).
   */
  async planner(): Promise<AgentPlanner | null> {
    if (!this.sendingAllowed() || !(await this.isConfigured())) return null;
    return { plan: (instruction, observation) => this.plan(instruction, observation) };
  }

  private async plan(instruction: string, observation: Observation): Promise<PlanResult> {
    // Re-checked at call time: disabling AI stops sending immediately.
    if (!this.sendingAllowed()) return { ok: false, reason: "AI is turned off for this room." };
    const config = this.config;
    const key = config ? await this.credential(config.provider) : null;
    if (!config || !key) return { ok: false, reason: "No AI provider is set up for this room." };
    // Host's AI rules, checked before asking and again on the AI's answer.
    const s = this.settings();
    const app = foregroundApp(observation.uiSummary);
    if (s.aiApp && app !== s.aiApp) return { ok: false, reason: `The phone is not in ${s.aiApp}. The AI only works there in this room.` };
    const allowedKinds = s.aiActions.length ? s.aiActions : AI_ACTION_KINDS;
    const rules = [
      s.aiApp ? `Stay inside the ${s.aiApp} app. Never go to the home screen, switch apps, open Control Center or notifications, or open links that leave ${s.aiApp}.` : "",
      `You may only use: ${allowedKinds.join(", ")}. If that is not enough, reply with "none".`,
    ].filter(Boolean).join("\n");
    const user = `Rules from the host:\n${rules}\nInstruction: ${instruction}\nScreen size: ${observation.screenSize ? `${observation.screenSize.width}x${observation.screenSize.height} points` : "unknown"}\nVisible UI:\n${observation.uiSummary}`;
    try {
      let text: string;
      let image = observation.screenshot;
      try {
        if (this.prepareImage) image = this.prepareImage(image);
      } catch {
        image = observation.screenshot;
      }
      if (isSubscription(config.provider)) text = await this.viaSubscription(config.provider, config.model, key, user, image);
      else if (config.provider === "anthropic") text = await this.anthropic(config.model, key, user, image);
      else text = await this.openai(config.model, key, user, image);
      const plan = parsePlan(text, observation.screenSize);
      if (!plan.ok) return plan;
      if (!allowedKinds.includes(plan.action.kind as AiActionKind)) return { ok: false, reason: `The AI wanted to ${plan.action.kind}, which this room does not allow it to do.` };
      // Swipes from the top or bottom edge are iPhone's system gestures (home, app switcher,
      // notifications, Control Center): they leave the app, so the AI never starts one there.
      if (s.aiApp && plan.action.kind === "swipe" && observation.screenSize) {
        const edge = 50;
        const y = plan.action.from.y;
        if (y < edge || y > observation.screenSize.height - edge) return { ok: false, reason: `The AI tried a swipe that could leave ${s.aiApp}.` };
      }
      return plan;
    } catch (e) {
      // Never surface provider responses to friends: they can echo request details.
      const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      this.onFailure?.(`${config.provider}: ${detail.slice(0, 400)}`);
      return { ok: false, reason: "The AI provider did not answer." };
    }
  }

  private async viaSubscription(provider: AiSubscriptionId, model: string, credential: string, user: string, img: Uint8Array): Promise<string> {
    const subs = this.subscriptions;
    if (!subs) throw new Error("subscriptions unavailable");
    const req: PlanRequest = { system: SYSTEM_PROMPT, text: user, image: img, mediaType: detectMediaType(img), model };
    const runtime = { root: subs.root, timeoutMs: this.timeoutMs + 30_000 };
    if (provider === "claude") return (subs.claude ?? ((c, r) => runClaudePlan(c, r, runtime)))(credential, req);
    if (provider === "opencode" || provider === "openrouter" || provider === "local") {
      return (subs.opencode ?? ((p, c, r) => runOpenCodePlan(p, c, r, runtime)))(provider, credential, req);
    }
    const out =
      provider === "chatgpt"
        ? await (subs.codex ?? ((c, r) => runCodexPlan(c, r, runtime)))(credential, req)
        : await (subs.acp ?? ((p, c, r) => runAcpPlan(p, c, r, runtime)))(provider, credential, req);
    // Codex and Grok rotate their tokens; keep the new ones unless the Host reconnected meanwhile.
    if (out.refreshedCredential && (await subs.secrets.get(provider).catch(() => null)) === credential) {
      await subs.secrets.set(provider, out.refreshedCredential).catch(() => {});
    }
    return out.text;
  }

  private async post(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  private async anthropic(model: string, key: string, user: string, img: Uint8Array): Promise<string> {
    const r = (await this.post(
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": key, "anthropic-version": "2023-06-01" },
      {
        model,
        max_tokens: 300,
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: detectMediaType(img), data: Buffer.from(img).toString("base64") } },
              { type: "text", text: user },
            ],
          },
        ],
      },
    )) as { content?: { type?: string; text?: string }[] };
    return r.content?.find((c) => c.type === "text")?.text ?? "";
  }

  private async openai(model: string, key: string, user: string, img: Uint8Array): Promise<string> {
    const r = (await this.post(
      "https://api.openai.com/v1/chat/completions",
      { authorization: `Bearer ${key}` },
      {
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: user },
              { type: "image_url", image_url: { url: `data:${detectMediaType(img)};base64,${Buffer.from(img).toString("base64")}` } },
            ],
          },
        ],
      },
    )) as { choices?: { message?: { content?: string } }[] };
    return r.choices?.[0]?.message?.content ?? "";
  }
}
