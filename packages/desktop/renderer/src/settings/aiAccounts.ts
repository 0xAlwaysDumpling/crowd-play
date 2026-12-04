// What the Settings AI section shows for each AI_Account (Req 12.1), worked out from
// `state().ai.subscriptions`. Pure so it can be tested without rendering. The wording follows
// app.js's "Connect your AI" dialog, which this section replaces.
import type { HostState } from "@/lib/bridge";

export type AiConnection = HostState["ai"]["subscriptions"][number];
export type AiAccountId = AiConnection["provider"];
/** The accounts that connect with an API key (app.js AI_INFO kind "key"), in list order. */
export const KEY_ACCOUNTS = ["openrouter", "opencode"] as const satisfies readonly AiAccountId[];
export type KeyAccountId = (typeof KEY_ACCOUNTS)[number];
/** The accounts under "Other accounts" (app.js listed them in the plug-icon dialog), in list order. */
export const OTHER_ACCOUNTS = ["antigravity", "grok", "local"] as const satisfies readonly AiAccountId[];
/** The accounts that sign in through a CLI (app.js AI_INFO kind "cli"). */
export type CliAccountId = "claude" | "chatgpt" | "antigravity" | "grok";
/** app.js's default local model server URL (Ollama). */
export const LOCAL_DEFAULT_URL = "http://127.0.0.1:11434/v1";

export const ACCOUNT_NAME: Record<AiAccountId, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  antigravity: "Antigravity",
  grok: "Grok",
  opencode: "OpenCode Zen",
  openrouter: "OpenRouter",
  local: "Local model",
};
const CLI_NAME: Record<CliAccountId, string> = { claude: "Claude Code CLI", chatgpt: "Codex CLI", antigravity: "Antigravity CLI", grok: "Grok CLI" };

/** app.js's notice on the key step for each key account. */
export const KEY_NOTICE: Record<KeyAccountId, string> = {
  openrouter: "Validation only reads the key's limits and costs nothing. Usage is billed by OpenRouter. The key is saved encrypted on this Mac.",
  opencode: "Validation sends a tiny test request that may incur a small charge. Usage is billed by OpenCode. The key is saved encrypted on this Mac.",
};

export type SubscriptionAction = "connect" | "retry" | "cancel" | "disconnect" | "check-again";

export interface SubscriptionView {
  /** The status line under the account name. */
  readonly status: string;
  readonly action: SubscriptionAction;
  /** A sign-in is running: show the sign-in steps under the row. */
  readonly signingIn: boolean;
  readonly connected: boolean;
}

export function connectionOf(subs: readonly AiConnection[] | undefined, id: AiAccountId): AiConnection | undefined {
  return subs?.find((a) => a.provider === id);
}

/** The Claude or ChatGPT subscription row. */
export function subscriptionView(a: AiConnection | undefined, id: CliAccountId): SubscriptionView {
  const view = (status: string, action: SubscriptionAction, signingIn = false): SubscriptionView => ({ status, action, signingIn, connected: action === "disconnect" });
  if (!a) return view("Not connected", "connect");
  switch (a.status) {
    case "connected":
      return view("Connected", "disconnect");
    case "starting":
      return view("Preparing sign-in…", "cancel", true);
    case "pending":
      return view(a.message || "Waiting for sign-in", "cancel", true);
    case "error":
      return view(a.message || "Sign-in could not finish.", "retry");
    default:
      return a.installed === false ? view(`Not installed. Install ${CLI_NAME[id]}, then check again.`, "check-again") : view("Not connected", "connect");
  }
}

/** The Local model row's status line (app.js AI_INFO.local). */
export function localStatus(a: AiConnection | undefined): string {
  if (a?.status === "connected") return "Connected";
  if (a?.installed === false) return "Not installed. Install OpenCode.";
  return "Use Ollama, LM Studio or another server on this computer.";
}
/** The "Other accounts" row's status line. */
export function otherStatus(subs: readonly AiConnection[] | undefined): string {
  const on = OTHER_ACCOUNTS.filter((id) => connectionOf(subs, id)?.status === "connected");
  if (on.length === 0) return "Antigravity, Grok or a local model";
  return `${on.map((id) => ACCOUNT_NAME[id]).join(" and ")} connected`;
}
/** Whether an "Other accounts" sign-in is running or failed, so the list must stay open. */
export function otherBusy(subs: readonly AiConnection[] | undefined): boolean {
  return OTHER_ACCOUNTS.some((id) => {
    const s = connectionOf(subs, id)?.status;
    return s === "starting" || s === "pending" || s === "error";
  });
}
/** The key accounts that are connected, in list order. */
export function connectedKeys(subs: readonly AiConnection[] | undefined): KeyAccountId[] {
  return KEY_ACCOUNTS.filter((id) => connectionOf(subs, id)?.status === "connected");
}

/** The API key row's status line. */
export function keyStatus(subs: readonly AiConnection[] | undefined): string {
  const on = connectedKeys(subs);
  if (on.length === 0) return "OpenRouter or OpenCode Zen";
  return `${on.map((id) => ACCOUNT_NAME[id]).join(" and ")} key connected`;
}

/** Whether any AI_Account is connected (the "Let friends ask the AI" switch needs one to turn on). */
export function anyConnected(state: Pick<HostState, "ai"> | null): boolean {
  return !!state && (state.ai.configured || state.ai.subscriptions.some((a) => a.status === "connected"));
}
