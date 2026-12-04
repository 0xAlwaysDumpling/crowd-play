// Step 3 Start the room, after phone-design-1 prototype.html `#t-setup-start` (Req 9.1,
// 9.5-9.8): the task column (Rules_Editor with presets, phone and sharing readiness, Start
// room) and the Setup_Preview Friends_Preview. The editor reports its local rules to the
// draft store, which the preview reads, so the preview follows every edit at once.
import { useEffect, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { cn } from "@phone-harness/ui/lib/utils";
import { pickRules } from "@/rules/rulesEdit";
import { RulesEditor } from "@/rules/RulesEditor";
import { HOME } from "@/shell/routes";
import { FriendsPreview } from "./FriendsPreview";
import { SetupHero } from "./SetupHero";
import { draftRules, useDraftRules } from "./start/draftRules";
import { previewAddressOf, readinessOf } from "./start/startSetup";
import type { SetupStepProps } from "./types";

export function StepRules({ state, call, navigate }: SetupStepProps) {
  const [starting, setStarting] = useState(false);
  const rules = useDraftRules(pickRules(state.settings));
  // A later visit starts again from the saved rules.
  useEffect(() => () => draftRules.set(null), []);
  const readiness = readinessOf(state);

  // Saves the editor's rules first, so the room starts with exactly what the Host sees even
  // if an earlier updateSettings is still in flight (Req 9.8). App.tsx shows the Room page
  // once the room is live; HOME drops the "start" step from the route.
  const start = async () => {
    setStarting(true);
    try {
      if ((await call("updateSettings", rules)) === undefined) return;
      if ((await call("startRoom")) !== undefined) navigate(HOME);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="setup-task">
      <SetupHero title="Set the room rules">
        These apply to this room. You can change them while it runs, and the next room starts with them.
      </SetupHero>
      <RulesEditor
        rules={state.settings}
        aiConfigured={state.ai.configured}
        onUpdate={(patch) => call("updateSettings", patch)}
        onRulesChange={draftRules.set}
        onConnectAi={() => navigate({ nav: "settings", section: "ai" })}
      />
      <div className="s1-bar s3-start-bar" role="group" aria-label="Start the room">
        <span className={cn("s3-dot", readiness.ready && "s3-dot-ok")} aria-hidden="true" />
        <span role="status">{starting ? "Starting the room…" : readiness.text}</span>
        <Button size="lg" className="ml-auto" disabled={!readiness.ready || starting} onClick={() => void start()}>
          Start room
        </Button>
      </div>
    </div>
  );
}

/** The Friends_Preview (Req 9.5, 9.6), following the editor's latest rules. */
export function StepRulesPreview({ state }: SetupStepProps) {
  const rules = useDraftRules(pickRules(state.settings));
  return (
    <>
      <div className="text-xs font-medium text-foreground">What friends will see</div>
      <FriendsPreview rules={rules} aiConfigured={state.ai.configured} address={previewAddressOf(state)} />
      <p className="m-0 text-xs text-muted-foreground">The preview follows your rules as you change them.</p>
    </>
  );
}
