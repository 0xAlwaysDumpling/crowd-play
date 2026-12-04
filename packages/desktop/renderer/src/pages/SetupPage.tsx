// The Setup_Flow (app.js "home" while no room is live), after phone-design-1 prototype.html
// `#t-setup*` (Req 8, 9, 18.1, 18.2, 18.5). Three columns: the Stepper, the shown step's
// task and its Setup_Preview. index.css (Setup section) hides the preview below 1240px
// and turns the Stepper into a row above one content column below 980px.
//
// route.step is the step the Host reopened from the Stepper or the Status_Block; it is
// shown while reachable, as app.js's `viewStep`. Each step's task and preview live in
// setup/Step*.tsx; this page only picks which pair to show.
import { type ComponentType, useCallback, useEffect, useState } from "react";
import { PageContent } from "@/shell/AppShell";
import { HOME, PAGE_TITLES, type SetupStep } from "@/shell/routes";
import { Toolbar } from "@/shell/Toolbar";
import { StepOnline, StepOnlinePreview } from "@/setup/StepOnline";
import { StepPhone, StepPhonePreview } from "@/setup/StepPhone";
import { StepRules, StepRulesPreview } from "@/setup/StepRules";
import { Stepper } from "@/setup/Stepper";
import { currentStepOf, type PhoneStage, setupViewOf } from "@/setup/steps";
import type { SetupStepProps } from "@/setup/types";
import type { PageProps } from "./types";

const STEP_PARTS: Readonly<Record<SetupStep, { Task: ComponentType<SetupStepProps>; Preview: ComponentType<SetupStepProps> }>> = {
  phone: { Task: StepPhone, Preview: StepPhonePreview },
  sharing: { Task: StepOnline, Preview: StepOnlinePreview },
  start: { Task: StepRules, Preview: StepRulesPreview },
};

export function SetupPage({ state, call, route, navigate }: PageProps) {
  const requested = route.nav === "room" ? (route.step ?? null) : null;
  /** The Step 1 screen the Host last chose, or null to start where a returning Host left off. */
  const [chosenStage, setChosenStage] = useState<PhoneStage | null>(null);
  const current = state ? currentStepOf(state) : null;

  // Asking for the step that is already current means "follow the flow": drop it, so the
  // page moves on when that step finishes (app.js cleared viewStep the same way).
  useEffect(() => {
    if (requested && requested === current) navigate(HOME);
  }, [requested, current, navigate]);

  const openStep = useCallback(
    (step: SetupStep) => navigate(step === current ? HOME : { nav: "room", step }),
    [current, navigate],
  );
  const setPhoneStage = useCallback(
    (stage: PhoneStage) => {
      setChosenStage(stage);
      if (current !== "phone") navigate({ nav: "room", step: "phone" });
    },
    [current, navigate],
  );

  if (!state) {
    return (
      <>
        <Toolbar title={PAGE_TITLES.setup} />
        <PageContent>
          <p className="text-sm text-muted-foreground">Loading…</p>
        </PageContent>
      </>
    );
  }

  const view = setupViewOf(state, requested, chosenStage);
  const { Task, Preview } = STEP_PARTS[view.shown];
  const stepProps: SetupStepProps = { state, call, navigate, view, setPhoneStage, openStep };
  return (
    <>
      <Toolbar
        title={PAGE_TITLES.setup}
        meta={<span className="hide-narrow text-xs text-muted-foreground">Step {view.number} of 3</span>}
      />
      <PageContent>
        <div className="setup-layout">
          <Stepper steps={view.steps} subSteps={view.subSteps} onOpenStep={openStep} onOpenSubStep={setPhoneStage} />
          <Task {...stepProps} />
          <aside className="setup-preview" aria-label="Preview">
            <Preview {...stepProps} />
          </aside>
        </div>
      </PageContent>
    </>
  );
}
