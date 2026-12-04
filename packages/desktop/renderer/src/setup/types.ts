import type { HostState } from "@/lib/bridge";
import type { PageProps } from "@/pages/types";
import type { SetupStep } from "@/shell/routes";
import type { PhoneStage, SetupView } from "./steps";

/**
 * What SetupPage hands each step's task column and Setup_Preview column. Each step lives
 * in its own file (StepPhone, StepOnline, StepRules) exporting a task component and a
 * preview component that take these props.
 */
export interface SetupStepProps {
  /** The latest `state()`; steps only render once it has arrived. */
  readonly state: HostState;
  readonly call: PageProps["call"];
  readonly navigate: PageProps["navigate"];
  /** The derived Stepper state (shown step, current step, Step 1 screen). */
  readonly view: SetupView;
  /** Shows another Step 1 screen (Phone type, Apple signing, Connect and check). */
  readonly setPhoneStage: (stage: PhoneStage) => void;
  /** Shows another step, e.g. Continue to Go online. */
  readonly openStep: (step: SetupStep) => void;
}
