// Settings > AI (Req 12; phone-design-1 prototype "t-settings" AI group). The "Let friends ask
// the AI" switch, then the Claude subscription, ChatGPT subscription and API key rows, then a
// collapsed "Other accounts" row with app.js's remaining accounts (Antigravity, Grok and a
// local model server via aiConnectLocal) so no connection flow is lost (Req 1.7). Each row
// shows its status and runs app.js's "Connect your AI" flows with the same AppController
// methods: aiConnect / aiSubmitCode / aiReopen / aiCancel for subscription sign-in, aiSaveKey
// for API keys, aiDisconnect, and aiCheckAgain after installing a CLI. This section and the
// Status_Block's AI entry replace app.js's unlabelled plug-icon dialog (Req 12.4).
//
// The sign-in steps follow `state().ai.subscriptions` (starting -> pending -> connected or
// error), so they survive leaving and reopening the page like the dialog's step did.
import { ExternalLink } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card } from "@phone-harness/ui/components/ui/card";
import { Input } from "@phone-harness/ui/components/ui/input";
import { Switch } from "@phone-harness/ui/components/ui/switch";
import { SegmentedControl } from "@phone-harness/ui/components/ui/toggle-group";
import { cn } from "@phone-harness/ui/lib/utils";
import { bridge, refreshAppState } from "@/lib/bridge";
import type { PageProps } from "@/pages/types";
import {
  ACCOUNT_NAME,
  type AiAccountId,
  anyConnected,
  type CliAccountId,
  connectedKeys,
  connectionOf,
  KEY_ACCOUNTS,
  KEY_NOTICE,
  type KeyAccountId,
  keyStatus,
  LOCAL_DEFAULT_URL,
  localStatus,
  OTHER_ACCOUNTS,
  otherBusy,
  otherStatus,
  subscriptionView,
} from "./aiAccounts";
import type { AutoSave } from "./useAutoSave";
import { SettingRow } from "./SettingRow";

export interface AiSectionProps extends Pick<PageProps, "state" | "call" | "navigate"> {
  readonly autoSave: AutoSave;
}

/** A row's id for busy and error bookkeeping. */
type RowId = "key" | AiAccountId;

const KEY_ITEMS = KEY_ACCOUNTS.map((id) => ({ value: id, label: ACCOUNT_NAME[id] }));

export function AiSection({ state, autoSave }: AiSectionProps) {
  const subs = state?.ai.subscriptions;
  const [busy, setBusy] = useState<RowId | null>(null);
  const [errors, setErrors] = useState<Partial<Record<RowId, string>>>({});
  const [done, setDone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyAccount, setKeyAccount] = useState<KeyAccountId>("openrouter");
  const [keyText, setKeyText] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const [localOpen, setLocalOpen] = useState(false);
  const [localUrl, setLocalUrl] = useState(LOCAL_DEFAULT_URL);

  /** app.js aiRun: one call at a time, a fixed message on failure, then re-read the state. */
  async function run<T>(row: RowId, work: () => Promise<T>, failure: string): Promise<{ ok: true; value: T } | { ok: false }> {
    setBusy(row);
    setDone(null);
    setErrors((e) => ({ ...e, [row]: undefined }));
    try {
      return { ok: true, value: await work() };
    } catch {
      setErrors((e) => ({ ...e, [row]: failure }));
      return { ok: false };
    } finally {
      setBusy(null);
      await refreshAppState();
    }
  }

  const aiEnabled = autoSave.value("aiEnabled");
  const connected = anyConnected(state);

  function subscriptionRow(id: CliAccountId) {
    const a = connectionOf(subs, id);
    const v = subscriptionView(a, id);
    const name = ACCOUNT_NAME[id];
    const primary = id === "claude" || id === "chatgpt";
    // Antigravity has no code or link: its CLI opens Google sign-in itself (app.js).
    const agy = id === "antigravity";
    const disabled = busy !== null;
    const actions: Record<typeof v.action, ReactNode> = {
      connect: (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void run(id, () => bridge().invoke("aiConnect", id), "Could not start sign-in. Please retry.").then(() => setCode(""))}>
          Connect
        </Button>
      ),
      retry: (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void run(id, () => bridge().invoke("aiConnect", id), "Could not start sign-in. Please retry.").then(() => setCode(""))}>
          {agy ? "Retry connection" : "Retry sign-in"}
        </Button>
      ),
      cancel: (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void run(id, () => bridge().invoke("aiCancel"), "Could not cancel sign-in. Please retry.")}>
          Cancel
        </Button>
      ),
      disconnect: (
        <Button variant="outline" size="sm" disabled={disabled} aria-label={`Disconnect ${name}`} onClick={() => void run(id, () => bridge().invoke("aiDisconnect", id), "Could not disconnect. Please retry.")}>
          Disconnect
        </Button>
      ),
      "check-again": (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void run(id, () => bridge().invoke("aiCheckAgain"), "Could not check the installed CLIs. Restart the app and retry.")}>
          Check again
        </Button>
      ),
    };
    const ready = a?.status === "pending" && (!!a.verificationUrl || agy);
    return (
      <AccountRow
        key={id}
        logo={primary ? <span className={cn("ai-logo", `ai-logo-${id}`)}>{id === "claude" ? "C" : "G"}</span> : <span className="ai-logo ai-logo-key">{name.charAt(0)}</span>}
        name={primary ? `${name} subscription` : name}
        status={v.status}
        connected={v.connected}
        error={errors[id]}
        control={actions[v.action]}
      >
        {v.signingIn && ready && agy ? (
          <p className="m-0 text-[13px] text-muted-foreground">Complete Google sign-in in the browser opened by Antigravity. Waiting for sign-in…</p>
        ) : v.signingIn && ready ? (
          <div className="flex flex-col gap-2.5">
            <p className="m-0 text-[13px] text-muted-foreground">
              {id === "claude"
                ? "Open Claude sign-in, approve the connection, then paste the code shown in your browser."
                : a?.userCode
                  ? `Open ${name} sign-in and enter or confirm this one-time code:`
                  : `Open ${name} sign-in and approve the connection.`}
            </p>
            {a?.userCode ? (
              <code aria-label={`${name} device code`} className="self-start rounded-md bg-sunken px-3 py-1.5 font-mono text-base tracking-widest">
                {a.userCode}
              </code>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void bridge()
                    .invoke("aiReopen")
                    .catch(() => setErrors((e) => ({ ...e, [id]: "Could not open sign-in. Cancel and retry." })))
                }
              >
                Open {name} sign-in
                <ExternalLink aria-hidden="true" />
              </Button>
            </div>
            {id === "claude" && a?.needsCode ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  const c = code.trim();
                  if (!c) return;
                  void run(id, () => bridge().invoke("aiSubmitCode", "claude", c), "Could not submit that code. Check it and retry.").then((r) => {
                    if (r.ok) setCode("");
                  });
                }}
              >
                <Input
                  aria-label="Code from the Claude sign-in page"
                  placeholder="Paste the code"
                  autoComplete="off"
                  spellCheck={false}
                  className="max-w-80 flex-1"
                  value={code}
                  disabled={busy !== null}
                  onChange={(e) => setCode(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={busy !== null || !code.trim()}>
                  Submit code
                </Button>
              </form>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">Waiting for you to finish signing in…</p>
            )}
          </div>
        ) : null}
      </AccountRow>
    );
  }

  const keysOn = connectedKeys(subs);
  const keyMissing = KEY_ACCOUNTS.every((id) => connectionOf(subs, id)?.installed === false);
  const saveKey = async () => {
    const k = keyText.trim();
    if (!k) return;
    const r = await run("key", () => bridge().invoke("aiSaveKey", keyAccount, k), "Could not save the API key. Please retry.");
    if (!r.ok) return;
    if (r.value.ok) {
      setKeyText("");
      setKeyOpen(false);
      setDone(`${ACCOUNT_NAME[keyAccount]} is connected.`);
    } else setErrors((e) => ({ ...e, key: r.value.message || "Validation failed. Please retry." }));
  };

  const local = connectionOf(subs, "local");
  const localOn = local?.status === "connected";
  const connectLocal = async () => {
    const url = localUrl.trim();
    if (!url) return;
    const r = await run("local", () => bridge().invoke("aiConnectLocal", url), "Could not connect to the local model server. Please retry.");
    if (!r.ok) return;
    if (r.value.ok) {
      setLocalOpen(false);
      setDone(`${ACCOUNT_NAME.local} is connected.`);
    } else setErrors((e) => ({ ...e, local: r.value.message || "Validation failed. Please retry." }));
  };
  const othersShown = otherOpen || otherBusy(subs);

  return (
    <Card>
      <SettingRow
        labelId="settings-ai-enabled"
        label="Let friends ask the AI"
        description={
          connected
            ? "The AI does one step on the phone per request. Rooms work without it."
            : "The AI does one step on the phone per request. Rooms work without it. Connect an account below to turn this on."
        }
        error={autoSave.error("aiEnabled")}
        control={
          <Switch
            aria-labelledby="settings-ai-enabled"
            checked={aiEnabled ?? false}
            disabled={aiEnabled === undefined || (!connected && !aiEnabled)}
            onCheckedChange={(checked) => void autoSave.save("aiEnabled", checked)}
          />
        }
      />
      {subscriptionRow("claude")}
      {subscriptionRow("chatgpt")}
      <AccountRow
        logo={<span className="ai-logo ai-logo-key">⌘</span>}
        name="API key"
        status={keyMissing && keysOn.length === 0 ? "OpenRouter or OpenCode Zen. Needs OpenCode installed." : keyStatus(subs)}
        connected={keysOn.length > 0}
        error={errors.key}
        control={
          keysOn.length > 0 ? (
            keysOn.map((id) => (
              <Button
                key={id}
                variant="outline"
                size="sm"
                disabled={busy !== null}
                aria-label={`Disconnect ${ACCOUNT_NAME[id]}`}
                onClick={() => void run("key", () => bridge().invoke("aiDisconnect", id), "Could not disconnect. Please retry.")}
              >
                {keysOn.length > 1 ? `Disconnect ${ACCOUNT_NAME[id]}` : "Disconnect"}
              </Button>
            ))
          ) : keyOpen ? (
            <Button variant="ghost" size="sm" disabled={busy === "key"} onClick={() => {
                setKeyOpen(false);
                setKeyText("");
                setErrors((e) => ({ ...e, key: undefined }));
              }}>
              Cancel
            </Button>
          ) : (
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => {
                setKeyOpen(true);
                setDone(null);
              }}>
              Add key
            </Button>
          )
        }
      >
        {keyOpen && keysOn.length === 0 ? (
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void saveKey();
            }}
          >
            <SegmentedControl ariaLabel="API key provider" className="self-start" value={keyAccount} onValueChange={setKeyAccount} items={KEY_ITEMS} disabled={busy === "key"} />
            <p className="m-0 text-xs text-muted-foreground">{KEY_NOTICE[keyAccount]}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="password"
                aria-label={`${ACCOUNT_NAME[keyAccount]} API key`}
                placeholder={`${ACCOUNT_NAME[keyAccount]} API key`}
                autoComplete="off"
                spellCheck={false}
                className="max-w-80 flex-1"
                value={keyText}
                disabled={busy === "key"}
                onChange={(e) => setKeyText(e.target.value)}
              />
              <Button type="submit" size="sm" disabled={busy !== null || !keyText.trim()}>
                {busy === "key" ? "Validating…" : "Save and validate"}
              </Button>
            </div>
          </form>
        ) : null}
      </AccountRow>
      <AccountRow
        logo={<span className="ai-logo ai-logo-key">+</span>}
        name="Other accounts"
        status={otherStatus(subs)}
        connected={OTHER_ACCOUNTS.some((id) => connectionOf(subs, id)?.status === "connected")}
        control={
          otherBusy(subs) ? null : (
            <Button variant="ghost" size="sm" aria-expanded={othersShown} onClick={() => setOtherOpen((o) => !o)}>
              {othersShown ? "Hide" : "Show"}
            </Button>
          )
        }
      />
      {othersShown ? (
        <>
          {subscriptionRow("antigravity")}
          {subscriptionRow("grok")}
          <AccountRow
            logo={<span className="ai-logo ai-logo-key">L</span>}
            name={ACCOUNT_NAME.local}
            status={localStatus(local)}
            connected={localOn}
            error={errors.local}
            control={
              localOn ? (
                <Button variant="outline" size="sm" disabled={busy !== null} aria-label={`Disconnect ${ACCOUNT_NAME.local}`} onClick={() => void run("local", () => bridge().invoke("aiDisconnect", "local"), "Could not disconnect. Please retry.")}>
                  Disconnect
                </Button>
              ) : localOpen ? (
                <Button variant="ghost" size="sm" disabled={busy === "local"} onClick={() => {
                    setLocalOpen(false);
                    setErrors((e) => ({ ...e, local: undefined }));
                  }}>
                  Cancel
                </Button>
              ) : (
                <Button variant="outline" size="sm" disabled={busy !== null || local?.installed === false} onClick={() => {
                    setLocalOpen(true);
                    setDone(null);
                  }}>
                  Set up
                </Button>
              )
            }
          >
            {localOpen && !localOn ? (
              <form
                className="flex flex-col gap-2.5"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void connectLocal();
                }}
              >
                <p className="m-0 text-xs text-muted-foreground">
                  Connect a model running on this computer with Ollama, LM Studio or another OpenAI-compatible server. The screenshot and request are sent to that local server.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label="Local model server URL"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={300}
                    className="max-w-80 flex-1 font-mono"
                    value={localUrl}
                    disabled={busy === "local"}
                    onChange={(e) => setLocalUrl(e.target.value)}
                  />
                  <Button type="submit" size="sm" disabled={busy !== null || !localUrl.trim()}>
                    {busy === "local" ? "Checking…" : "Check and connect"}
                  </Button>
                </div>
                <p className="m-0 text-xs text-muted-foreground">Ollama: http://127.0.0.1:11434/v1 · LM Studio: http://127.0.0.1:1234/v1. Only this computer's addresses are allowed.</p>
              </form>
            ) : null}
          </AccountRow>
        </>
      ) : null}
      {done ? (
        <p role="status" className="m-0 border-t border-border px-4 py-2.5 text-xs text-success">
          {done}
        </p>
      ) : null}
    </Card>
  );
}

/** One AI_Account (prototype .acct): logo, name and status, the action on the right, and its flow below. */
function AccountRow({ logo, name, status, connected, error, control, children }: {
  logo: ReactNode;
  name: string;
  status: string;
  connected: boolean;
  error?: string;
  control: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="ai-acct border-t border-border px-4 py-3.5">
      {logo}
      <div className="min-w-0">
        <div className="font-medium">{name}</div>
        <div className={cn("text-xs", connected ? "text-success" : "text-muted-foreground")}>{status}</div>
        {error ? (
          <p role="alert" className="m-0 mt-1 text-xs text-error">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">{control}</div>
      {children ? <div className="ai-acct-flow">{children}</div> : null}
    </div>
  );
}
