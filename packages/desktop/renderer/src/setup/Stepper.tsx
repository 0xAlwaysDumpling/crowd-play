// The Setup_Flow Stepper (Req 8.1-8.4), after phone-design-1 prototype.html `.stepper`:
// three steps with a number (a check once done), a title and a one-line status, and the
// Step 1 sub-steps under Step 1 while it is shown. Upcoming steps are drawn neutral, with
// no warning pill. Reachable steps are buttons that reopen the step, as in app.js.
// Layout per width lives in index.css (Setup section): a column from 980px, a row below.
import { Check } from "lucide-react";
import type { SetupStep } from "@/shell/routes";
import type { PhoneStage, StepView, SubStepView } from "./steps";

export interface StepperProps {
  readonly steps: readonly StepView[];
  readonly subSteps: readonly SubStepView[] | null;
  readonly onOpenStep: (step: SetupStep) => void;
  /** Opens a Step 1 screen. Only screens already reached are offered. */
  readonly onOpenSubStep?: (stage: PhoneStage) => void;
}

export function Stepper({ steps, subSteps, onOpenStep, onOpenSubStep }: StepperProps) {
  return (
    <ol className="setup-stepper" aria-label="Setup steps">
      {steps.map((step) => (
        <li key={step.id} className="setup-step" data-mark={step.mark} aria-current={step.mark === "current" ? "step" : undefined}>
          <button
            type="button"
            className="setup-step-button"
            disabled={!step.reachable}
            onClick={() => onOpenStep(step.id)}
          >
            <span className="setup-step-num" aria-hidden="true">
              {step.mark === "done" ? <Check className="size-3.5" strokeWidth={2.5} /> : step.number}
            </span>
            <span className="min-w-0">
              <span className="setup-step-title">{step.title}</span>
              <span className="setup-step-status">{step.status}</span>
              {step.mark === "done" ? <span className="sr-only"> (done)</span> : null}
            </span>
          </button>
          {step.id === "phone" && subSteps ? (
            <ul className="setup-substeps" aria-label="Connect your phone steps">
              {subSteps.map((sub) => (
                <li key={sub.id} data-mark={sub.mark} aria-current={sub.mark === "current" ? "step" : undefined}>
                  <button
                    type="button"
                    className="setup-substep-button"
                    disabled={sub.mark === "upcoming" || !onOpenSubStep}
                    onClick={() => onOpenSubStep?.(sub.id)}
                  >
                    {sub.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ol>
  );
}
