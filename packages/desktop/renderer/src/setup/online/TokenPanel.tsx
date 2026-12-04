// Step 2 "ngrok auth token" panel (Req 8.11, 8.14), after prototype.html
// `#t-setup-online`: the saved tokens as a radio list and a field to paste another one.
// Ports app.js renderNgrok / saveToken: `selectNgrokToken`, `removeNgrokToken` (after a
// confirm), `saveProviderToken("ngrok", …)` as soon as a whole token is pasted or typed,
// and "Set up for me" (`autoSetupSharing`) while ngrok is not installed.
import { ArrowUpRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { Input } from "@phone-harness/ui/components/ui/input";
import { StatusPill } from "@phone-harness/ui/components/ui/status-pill";
import type { SetupStepProps } from "../types";
import { installPillOf, isNgrokToken, NGROK_TOKEN_ERROR, NGROK_TOKEN_URL, tokenRowsOf } from "./onlineSetup";
const INPUT_ID = "s2-token-input";
export function TokenPanel({ state, call }: Pick<SetupStepProps, "state" | "call">) {
  const sh = state.sharing;
  const n = sh.ngrok;
  const live = state.room.active;
  const rows = tokenRowsOf(sh);
  const pill = installPillOf(n.installed);
  const auto = sh.autoSetup;
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  /** The token being saved, so a paste and the input event after it save once (app.js tokenSaving). */
  const saving = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focused = useRef(false);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  // When automatic setup waits for a token, put the cursor in the field once (app.js tokenFocused).
  useEffect(() => {
    if (auto?.needsToken && !focused.current) {
      focused.current = true;
      document.getElementById(INPUT_ID)?.focus();
    }
    if (!auto?.needsToken) focused.current = false;
  }, [auto?.needsToken]);
  const save = async (text: string, showInvalid: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    const token = text.trim();
    if (!token) return setError(null);
    if (!isNgrokToken(token)) {
      if (showInvalid) setError(NGROK_TOKEN_ERROR);
      return;
    }
    if (token === saving.current) return;
    saving.current = token;
    setError(null);
    try {
      if (await call("saveProviderToken", "ngrok", token)) {
        setValue((v) => (v.trim() === token ? "" : v));
        setNotice("ngrok token saved, encrypted on this Mac. Checking it now…");
      }
    } finally {
      saving.current = "";
    }
  };
  const remove = (id: string, title: string) => {
    if (window.confirm(`Remove the ngrok ${title.toLowerCase()}?`)) void call("removeNgrokToken", id);
  };
  const setUp = async () => {
    setSettingUp(true);
    try {
      await call("autoSetupSharing");
    } finally {
      setSettingUp(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>ngrok auth token</CardTitle>
        <StatusPill tone={pill.tone}>{pill.text}</StatusPill>
        <CardAction>
          <a className="s2-link" href={NGROK_TOKEN_URL} target="_blank" rel="noopener noreferrer">
            Get a token <ArrowUpRight aria-hidden="true" />
          </a>
        </CardAction>
      </CardHeader>
      {n.installed === false ? (
        <div className="s2-install">
          <span className="text-sm">ngrok is not installed on this Mac yet. The app can install it with Homebrew.</span>
          <Button
            size="sm"
            className="ml-auto"
            disabled={live || settingUp || !sh.canAutoSetup || !!(auto?.running && !auto.needsToken)}
            onClick={() => void setUp()}
          >
            {settingUp ? "Working…" : "Set up for me"}
          </Button>
        </div>
      ) : null}
      {auto ? (
        <p className="s2-note" role="status">
          {auto.running ? <span className="s2-spin" aria-hidden="true" /> : null}
          {auto.message}
        </p>
      ) : null}
      <div className="s2-tokens" role="radiogroup" aria-label="ngrok auth token in use">
        {rows.map((t) => (
          <label key={t.id} className="s2-token" data-active={t.active || undefined}>
            <input
              type="radio"
              name="ngrok-token"
              value={t.id}
              checked={t.active}
              disabled={live || sh.checking}
              onChange={() => void call("selectNgrokToken", t.id)}
            />
            <span className="flex min-w-0 flex-col">
              <span className="font-mono text-sm">{t.title}</span>
              <span className="text-xs text-muted-foreground">{t.detail}</span>
            </span>
            {t.removable ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={live}
                onClick={(e) => {
                  e.preventDefault();
                  remove(t.id, t.title);
                }}
              >
                Remove
              </Button>
            ) : (
              <span />
            )}
          </label>
        ))}
        <form
          className="s2-token s2-token-new"
          onSubmit={(e) => {
            e.preventDefault();
            void save(value, true);
          }}
        >
          <span className="s2-radio" aria-hidden="true" />
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="sr-only">{rows.length ? "Add another token" : "ngrok auth token"}</span>
            <Input
              id={INPUT_ID}
              type="password"
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              placeholder={rows.length ? "Paste another token" : "Paste your token from dashboard.ngrok.com"}
              disabled={live}
              value={value}
              aria-invalid={error ? true : undefined}
              onPaste={(e) => {
                const text = e.currentTarget;
                setTimeout(() => void save(text.value, true), 0);
              }}
              onChange={(e) => {
                const next = e.target.value;
                setValue(next);
                setError(null);
                setNotice(null);
                if (timer.current) clearTimeout(timer.current);
                timer.current = setTimeout(() => void save(next, false), 600);
              }}
              onBlur={(e) => void save(e.target.value, true)}
            />
          </label>
          <span />
        </form>
      </div>
      {error ? (
        <p className="s2-error" role="alert">
          {error}
        </p>
      ) : notice ? (
        <p className="s2-note" role="status">
          {notice}
        </p>
      ) : (
        <p className="s2-note">It saves when you paste it, and the app checks it right away.</p>
      )}
    </Card>
  );
}
