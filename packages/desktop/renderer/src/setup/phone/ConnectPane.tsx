// Step 1 Connect and check (Req 8.9, 8.10, 8.14), after prototype.html `#t-setup`: the
// setup checks as a list with the current check's how-to directly under it. Ports app.js
// renderFlow's phone pane: the same `setup.steps` / `instructions` / `failure` / `summary`,
// the controller's own automatic cadence on Android (`autoChecking`, every 2 seconds),
// `verifySetupStep` behind Check now, and `keepScreenAwake` for an Android phone that locks.
import { Check } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { StatusPill } from "@phone-harness/ui/components/ui/status-pill";
import { phoneNameOf } from "@/shell/status";
import { SetupHero } from "../SetupHero";
import { previousPhoneStage } from "../steps";
import type { SetupStepProps } from "../types";
import { checkRowsOf, signedByOf } from "./phoneSetup";

export function ConnectPane({ state, call, setPhoneStage, openStep }: SetupStepProps) {
  const s = state.setup;
  const ios = state.platform === "ios";
  const [checking, setChecking] = useState(false);
  const [waking, setWaking] = useState(false);
  const rows = checkRowsOf(s);
  const signedBy = ios ? signedByOf(s.signing) : null;
  const back = previousPhoneStage(state.platform, "connect");
  const awake = s.screenAwake;

  const checkNow = async () => {
    setChecking(true);
    try {
      await call("verifySetupStep");
    } finally {
      setChecking(false);
    }
  };
  const keepAwake = async () => {
    setWaking(true);
    try {
      await call("keepScreenAwake");
    } finally {
      setWaking(false);
    }
  };

  return (
    <div className="setup-task">
      <SetupHero title={ios ? "Connect your iPhone" : "Connect your Android phone"}>
        {s.ready
          ? "Every check passed."
          : s.autoChecking
            ? "The app checks each step for you every 2 seconds. Follow the highlighted one."
            : "Follow the highlighted step, then press Check now."}
      </SetupHero>
      <Card>
        <CardHeader>
          <CardTitle>{ios ? "iPhone" : "Android"}</CardTitle>
          {signedBy ? <span className="s1-tag">Signed by {signedBy}</span> : null}
          {back ? (
            <CardAction>
              <Button variant="ghost" size="sm" onClick={() => setPhoneStage(back)}>
                Change
              </Button>
            </CardAction>
          ) : null}
        </CardHeader>
        <ul className="s1-checks" aria-label="Setup checks">
          {rows.map((row) => (
            <Fragment key={row.id}>
              <li data-mark={row.mark} aria-current={row.mark === "now" ? "step" : undefined}>
                <span className="s1-check-mark" aria-hidden="true">
                  {row.mark === "done" ? <Check strokeWidth={2.5} /> : row.mark === "later" ? row.number : null}
                </span>
                {row.mark === "now" ? <strong className="font-medium">{row.label}</strong> : <span>{row.label}</span>}
                {row.mark === "now" ? <StatusPill tone="attention">{checking ? "Checking" : "Waiting"}</StatusPill> : null}
                {row.mark === "done" ? <span className="sr-only">(done)</span> : null}
              </li>
              {row.mark === "now" && (s.instructions.length || s.failure) ? (
                <li className="s1-howto">
                  {s.instructions.length ? (
                    <div className="s1-howto-box">
                      <strong className="font-medium">What to do</strong>
                      <ol>
                        {s.instructions.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ol>
                    </div>
                  ) : null}
                  {s.failure ? (
                    <div className="s1-failure" role="alert">
                      <strong className="font-medium">Not yet</strong> {s.failure.correctiveAction}
                    </div>
                  ) : null}
                </li>
              ) : null}
            </Fragment>
          ))}
        </ul>
        {s.ready && s.summary ? (
          <div className="s1-summary" role="status">
            {s.summary}
          </div>
        ) : null}
        {awake && !awake.stayOn ? (
          <div className="s1-awake">
            <strong className="font-medium">Keep the screen on while plugged in</strong>
            <span className="text-xs text-muted-foreground">
              Your phone locks after {awake.timeoutMs ? `${Math.round(awake.timeoutMs / 1000)} seconds` : "a short time"} without a touch, which pauses
              the room. This turns on Developer options › Stay awake, so the screen stays on while the phone charges. You can turn it off there later.
            </span>
            <Button size="sm" className="self-start" disabled={waking} onClick={() => void keepAwake()}>
              {waking ? "Working…" : "Keep screen on"}
            </Button>
          </div>
        ) : null}
        <div className="s1-foot">
          <span className="text-xs text-muted-foreground">
            {s.ready ? (phoneNameOf(s.summary) ?? "Phone ready") : s.autoChecking ? "Checking automatically" : "Checks run when you press Check now"}
          </span>
          {s.ready ? (
            <Button size="sm" className="ml-auto" onClick={() => openStep("sharing")}>
              Continue
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="ml-auto" disabled={checking} onClick={() => void checkNow()}>
              {checking ? "Checking…" : "Check now"}
            </Button>
          )}
        </div>
      </Card>
    </div>
  );
}
