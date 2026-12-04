// Step 2 "Checks" panel (Req 8.11, 8.14), after prototype.html `#t-setup-online`: the five
// sharing checks as a list with the passed-check count and Check again. Ports app.js
// renderFlow's sharing checks, guidance, untested options and manual steps, and
// btn-checks (`runSharingChecks`).
import { Check, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { StatusPill } from "@phone-harness/ui/components/ui/status-pill";
import type { SetupStepProps } from "../types";
import { canCheckOf, checksPillOf, recentToastOf, shareCheckRowsOf } from "./onlineSetup";
export function ChecksPanel({ state, call }: Pick<SetupStepProps, "state" | "call">) {
  const sh = state.sharing;
  const [busy, setBusy] = useState(false);
  const rows = shareCheckRowsOf(sh);
  const pill = checksPillOf(sh);
  const checking = busy || sh.checking;
  const toast = recentToastOf(sh, Date.now());
  const checkAgain = async () => {
    setBusy(true);
    try {
      await call("runSharingChecks");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Checks</CardTitle>
        <StatusPill tone={pill.tone}>{pill.text}</StatusPill>
        <CardAction>
          <Button variant="outline" size="sm" disabled={busy || !canCheckOf(state)} onClick={() => void checkAgain()}>
            {checking ? "Checking…" : sh.checks.length ? "Check again" : "Check"}
          </Button>
        </CardAction>
      </CardHeader>
      <ul className="s2-checks" aria-label="Sharing checks" aria-busy={checking || undefined}>
        {rows.map((row) => (
          <li key={row.key} data-mark={row.mark}>
            <span className="s2-check-mark" aria-hidden="true">
              {row.mark === "done" ? <Check strokeWidth={2.5} /> : row.mark === "failed" ? <X strokeWidth={2.5} /> : row.number}
            </span>
            <span>
              {row.label}
              {row.mark === "done" ? <span className="sr-only"> (passed)</span> : row.mark === "failed" ? <span className="sr-only"> (failed)</span> : null}
            </span>
            <span className="s2-check-detail">{row.detail}</span>
          </li>
        ))}
      </ul>
      {sh.guidance.length ? (
        <div className="s2-guidance" role="alert">
          {sh.guidance.map((g) => (
            <div key={`${g.failed}-${g.title}`} className="s1-failure">
              <strong className="font-medium">{g.title}</strong> {g.correctiveAction}
            </div>
          ))}
        </div>
      ) : null}
      {toast ? (
        <p className="s2-note" role="status">
          {toast}
        </p>
      ) : null}
      {sh.notValidated.length ? (
        <p className="s2-note">{sh.notValidated.map((o) => `${o.label}: ${o.note.toLowerCase()}`).join(" · ")}</p>
      ) : null}
      {sh.steps.length ? (
        <details className="s2-manual">
          <summary>Manual setup steps</summary>
          <ol>
            {sh.steps.map((st) => (
              <li key={st.id}>
                <strong className="font-medium">{st.title}.</strong> {st.instructions}
                {st.helpUrl ? (
                  <>
                    {" "}
                    <a className="s2-link" href={st.helpUrl} target="_blank" rel="noopener noreferrer">
                      Open help
                    </a>
                  </>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </Card>
  );
}
