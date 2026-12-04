// Setup_Flow step and sub-step state (Req 8.1-8.4, 8.8), derived from the AppController
// state. Pure, so it can be tested without a window. The rules follow app.js renderFlow:
//
// - The first unfinished step is the current one: phone until `setup.ready`, then sharing
//   until `sharing.ready`, then start.
// - A step is reachable once every step before it is done. The Host (or the Status_Block)
//   can reopen a reachable step; asking for the current step or an unreachable one shows
//   the current step.
// - Step 1 has three screens ("phone stages"): Phone type, Apple signing (iPhone only) and
//   Connect and check. A returning Host starts on Connect and check once checks have begun
//   or iPhone signing is saved, and an iPhone without signing info is sent back to signing.
import type { HostState } from "../lib/bridge";
import type { SetupStep } from "../shell/routes";
import { phoneNameOf, providerNameOf } from "../shell/status";

export const SETUP_STEPS: readonly SetupStep[] = Object.freeze(["phone", "sharing", "start"]);

/** The screens of Step 1. "signing" exists on iPhone only (Req 8.8). */
export type PhoneStage = "platform" | "signing" | "connect";

/** How the Stepper draws a step or sub-step. Upcoming is neutral, never a warning (Req 8.4). */
export type StepMark = "done" | "current" | "upcoming";

export interface StepView {
  readonly id: SetupStep;
  /** 1-3. */
  readonly number: 1 | 2 | 3;
  readonly title: string;
  /** The one-line status under the title (Req 8.1). */
  readonly status: string;
  readonly mark: StepMark;
  /** True when every earlier step is done, so the Host can open this step. */
  readonly reachable: boolean;
}

export interface SubStepView {
  readonly id: PhoneStage;
  readonly label: string;
  readonly mark: StepMark;
}

export interface SetupView {
  /** The step being shown: the requested step when reachable, else the first unfinished one. */
  readonly shown: SetupStep;
  /** The first unfinished step. */
  readonly current: SetupStep;
  /** The shown step's number, for "Step N of 3" in the Toolbar (Req 8.2). */
  readonly number: 1 | 2 | 3;
  readonly steps: readonly StepView[];
  /** The Step 1 sub-steps while Step 1 is shown (Req 8.3), else null. */
  readonly subSteps: readonly SubStepView[] | null;
  /** The Step 1 screen to show. */
  readonly phoneStage: PhoneStage;
}

export const STEP_TITLES: Readonly<Record<SetupStep, string>> = Object.freeze({
  phone: "Connect your phone",
  sharing: "Go online",
  start: "Start the room",
});

export const SUB_STEP_LABELS: Readonly<Record<PhoneStage, string>> = Object.freeze({
  platform: "Phone type",
  signing: "Apple signing",
  connect: "Connect and check",
});

/** The Step 1 screens for a platform, in order. Android skips Apple signing (Req 8.8). */
export function phoneStagesFor(platform: HostState["platform"]): readonly PhoneStage[] {
  return platform === "ios" ? ["platform", "signing", "connect"] : ["platform", "connect"];
}

export function currentStepOf(state: HostState): SetupStep {
  if (!state.setup.ready) return "phone";
  return state.sharing.ready ? "start" : "sharing";
}

export function reachableOf(state: HostState): Readonly<Record<SetupStep, boolean>> {
  return { phone: true, sharing: state.setup.ready, start: state.setup.ready && state.sharing.ready };
}

/** The step to show for a requested one (route.step), as app.js handled its reopened `viewStep`. */
export function shownStepOf(state: HostState, requested: SetupStep | null | undefined): SetupStep {
  const current = currentStepOf(state);
  if (!requested || requested === current || !reachableOf(state)[requested]) return current;
  return requested;
}

/**
 * The Step 1 screen to show, given the one the Host last chose (null before any choice).
 * Mirrors app.js's phoneStage rules.
 */
export function phoneStageOf(state: HostState, chosen: PhoneStage | null | undefined): PhoneStage {
  const ios = state.platform === "ios";
  let stage: PhoneStage;
  if (chosen == null) {
    const started = state.setup.steps.some((st) => st.done);
    stage = started || (ios && !state.setup.needsSigningInfo) ? "connect" : "platform";
  } else {
    stage = chosen;
  }
  if (stage === "signing" && !ios) stage = "connect";
  // The iPhone checks cannot pass without signing info, so send the Host back for it.
  if (stage === "connect" && ios && state.setup.needsSigningInfo && !state.setup.ready) stage = "signing";
  return stage;
}

/** The Step 1 screen after `stage` (Continue), or null on the last one. */
export function nextPhoneStage(platform: HostState["platform"], stage: PhoneStage): PhoneStage | null {
  const order = phoneStagesFor(platform);
  return order[order.indexOf(stage) + 1] ?? null;
}

/** The Step 1 screen before `stage` (Back), or null on the first one. */
export function previousPhoneStage(platform: HostState["platform"], stage: PhoneStage): PhoneStage | null {
  const order = phoneStagesFor(platform);
  const i = order.indexOf(stage);
  return i > 0 ? (order[i - 1] ?? null) : null;
}

const platformLabel = (state: HostState) => (state.platform === "android" ? "Android" : "iPhone");

function phoneStatus(state: HostState, stage: PhoneStage): string {
  const s = state.setup;
  if (s.ready) return `${phoneNameOf(s.summary) ?? platformLabel(state)} · ready`;
  if (s.failure) return `${platformLabel(state)} · needs a fix`;
  if (stage === "connect" || s.autoChecking || s.steps.some((st) => st.done)) return `${platformLabel(state)} · checking`;
  return platformLabel(state);
}

function sharingStatus(state: HostState): string {
  const sh = state.sharing;
  const provider = providerNameOf(state);
  if (sh.ready) {
    const passed = sh.checks.filter((c) => c.passed).length;
    return sh.checks.length ? `${provider ?? "Sharing"} · ${passed} of ${sh.checks.length} checks` : `${provider ?? "Sharing"} · ready`;
  }
  if (sh.checking || sh.autoSetup?.running || sh.state === "checking") return `Checking ${provider ?? "sharing"}`;
  if (sh.state === "failed") return `${provider ?? "Sharing"} · needs a fix`;
  return `${provider ?? "A"} link for friends`;
}

function markOf(id: SetupStep, shown: SetupStep, done: boolean): StepMark {
  if (id === shown) return "current";
  return done ? "done" : "upcoming";
}

function subStepsOf(state: HostState, stage: PhoneStage): SubStepView[] {
  const order = phoneStagesFor(state.platform);
  const at = order.indexOf(stage);
  return order.map((id, i) => ({
    id,
    label: SUB_STEP_LABELS[id],
    // Once the phone is ready every screen is done except the one being looked at.
    mark: i === at ? "current" : i < at || state.setup.ready ? "done" : "upcoming",
  }));
}

/** Everything the Stepper and the Toolbar need for one render. */
export function setupViewOf(
  state: HostState,
  requested?: SetupStep | null,
  chosenStage?: PhoneStage | null,
): SetupView {
  const current = currentStepOf(state);
  const shown = shownStepOf(state, requested);
  const reachable = reachableOf(state);
  const phoneStage = phoneStageOf(state, chosenStage);
  const done: Record<SetupStep, boolean> = { phone: state.setup.ready, sharing: state.sharing.ready, start: false };
  const status: Record<SetupStep, string> = {
    phone: phoneStatus(state, phoneStage),
    sharing: sharingStatus(state),
    start: "Pick the rules",
  };
  const steps = SETUP_STEPS.map((id, i) => ({
    id,
    number: (i + 1) as 1 | 2 | 3,
    title: STEP_TITLES[id],
    status: status[id],
    mark: markOf(id, shown, done[id]),
    reachable: reachable[id],
  }));
  return {
    shown,
    current,
    number: (SETUP_STEPS.indexOf(shown) + 1) as 1 | 2 | 3,
    steps,
    subSteps: shown === "phone" ? subStepsOf(state, phoneStage) : null,
    phoneStage,
  };
}
