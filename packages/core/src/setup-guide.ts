/**
 * Phone Setup_Guide state machine (Requirements 1.1 to 1.4). Pure logic: the
 * verifiers that touch the Mac and the phone are injected by the Desktop_App.
 */
import { SETUP_STEPS, type SetupProgress, type SetupStep } from "./models.js";

export interface StepVerification {
  readonly passed: boolean;
  /** Specific corrective action when the step failed. Defaults to the step's generic action. */
  readonly correctiveAction?: string;
}

export type StepVerifier = () => Promise<StepVerification>;
/** One verifier per step in the platform's step list. */
export type SetupVerifiers = Readonly<Partial<Record<SetupStep, StepVerifier>>>;

export const SETUP_STEP_LABELS: Readonly<Record<SetupStep, string>> = {
  "usb-connected": "Connect the iPhone by USB",
  "mac-trusted": "Trust this Mac",
  "developer-mode": "Turn on Developer Mode",
  "wda-signed": "Sign the phone control runner",
  "developer-certificate-trusted": "Trust the developer certificate",
  "ui-automation-enabled": "Turn on UI Automation",
  "android-developer-options": "Turn on Developer options",
  "android-usb-debugging": "Turn on USB debugging",
  "android-usb-connected": "Connect the phone by USB",
  "android-usb-authorized": "Allow USB debugging for this Mac",
};

export const SETUP_STEP_ACTIONS: Readonly<Record<SetupStep, string>> = {
  "usb-connected": "Plug the iPhone into this Mac with a USB cable and unlock it.",
  "mac-trusted": "Unlock the iPhone and tap Trust when it asks whether to trust this computer, then enter your passcode.",
  "developer-mode":
    "On the iPhone open Settings > Privacy & Security > Developer Mode, turn it on, and restart the phone when asked.",
  "wda-signed": "Xcode could not sign the runner with this team. Check the signing team above, then try again.",
  "developer-certificate-trusted":
    "On the iPhone open Settings > General > VPN & Device Management, choose your developer account, and tap Trust.",
  "ui-automation-enabled": "On the iPhone open Settings > Developer and turn on Enable UI Automation.",
  "android-developer-options":
    "No phone is visible yet. Turn on Developer options and USB debugging (next step), and keep the phone plugged in.",
  "android-usb-debugging":
    "The phone is not visible to this Mac's Android tools. Turn on USB debugging in Developer options and keep the phone plugged in.",
  "android-usb-connected": "Plug the phone into this Mac with a USB data cable. Some charging-only cables do not work.",
  "android-usb-authorized":
    "Unlock the phone. When it asks \"Allow USB debugging?\", check \"Always allow from this computer\" and tap Allow.",
};

/**
 * Step-by-step instructions shown for the current step before any check runs.
 * Android paths name both stock Android and Samsung menus, which differ.
 */
export const SETUP_STEP_INSTRUCTIONS: Readonly<Record<SetupStep, readonly string[]>> = {
  "usb-connected": ["Plug the iPhone into this Mac with a USB cable.", "Unlock the iPhone."],
  "mac-trusted": ["Unlock the iPhone.", "When it asks \"Trust This Computer?\", tap Trust and enter your passcode."],
  "developer-mode": [
    "On the iPhone open Settings > Privacy & Security > Developer Mode.",
    "Turn it on and restart the phone when asked.",
    "After the restart, unlock the phone and confirm Turn On.",
  ],
  "wda-signed": [
    "Pick your signing team above and press Save.",
    "Keep the iPhone connected and unlocked. Signing can take a few minutes the first time.",
  ],
  "developer-certificate-trusted": [
    "On the iPhone open Settings > General > VPN & Device Management.",
    "Choose your developer account and tap Trust.",
  ],
  "ui-automation-enabled": ["On the iPhone open Settings > Developer.", "Turn on Enable UI Automation."],
  "android-developer-options": [
    "On the phone open Settings > About phone. On Samsung, also open Software information.",
    "Tap Build number seven times. Enter your PIN if asked. You'll see \"Developer mode has been turned on\".",
  ],
  "android-usb-debugging": [
    "Go back to Settings. Open Developer options: it is at the bottom of Settings on Samsung, or under System on other phones.",
    "Turn on USB debugging and confirm.",
  ],
  "android-usb-connected": [
    "Plug the phone into this Mac with a USB cable that carries data. Some charging-only cables do not work.",
    "If you use a dock or hub and the phone does not show up, plug it straight into the Mac.",
  ],
  "android-usb-authorized": [
    "Unlock the phone.",
    "When it asks \"Allow USB debugging?\", tick \"Always allow from this computer\" and tap Allow.",
    "If no prompt appears, unplug the cable and plug it back in.",
  ],
};

export interface RecoveryGuidance {
  /** The named failure, e.g. the setup step or Reachability_Check. */
  readonly failed: string;
  readonly title: string;
  readonly correctiveAction: string;
}

export function setupGuidance(step: SetupStep, correctiveAction?: string): RecoveryGuidance {
  const action = correctiveAction?.trim() ? correctiveAction : SETUP_STEP_ACTIONS[step];
  return { failed: step, title: `Setup step failed: ${SETUP_STEP_LABELS[step]}`, correctiveAction: action };
}

export interface PhoneIdentity {
  readonly model: string;
  /** OS version number, e.g. "27.2.1" or "15". */
  readonly iosVersion: string;
  /** Defaults to iOS. */
  readonly platform?: "ios" | "android";
}

/** Requirements 1.4 and 15.4: the ready confirmation names the model and OS version. */
export function readySummary(phone: PhoneIdentity): string {
  const os = phone.platform === "android" ? "Android" : "iOS";
  return `Your phone is ready: ${phone.model}, ${os} ${phone.iosVersion}.`;
}

export interface StepOutcome {
  readonly step: SetupStep;
  readonly passed: boolean;
  readonly guidance: RecoveryGuidance | null;
}

export class SetupGuide {
  private verified: SetupStep[] = [];
  private lastFailure: { step: SetupStep; guidance: RecoveryGuidance } | null = null;
  private running = false;

  constructor(
    private readonly verifiers: SetupVerifiers,
    readonly steps: readonly SetupStep[] = SETUP_STEPS,
  ) {
    for (const step of steps) if (!verifiers[step]) throw new Error(`no verifier for setup step ${step}`);
  }

  /** The step the Host should do now, or null once every step verified. */
  currentStep(): SetupStep | null {
    return this.steps[this.verified.length] ?? null;
  }

  isReady(): boolean {
    return this.verified.length === this.steps.length;
  }

  progress(): SetupProgress {
    return {
      currentStep: this.currentStep(),
      verifiedSteps: [...this.verified],
      lastFailure: this.lastFailure
        ? { step: this.lastFailure.step, guidance: this.lastFailure.guidance.correctiveAction }
        : null,
    };
  }

  lastGuidance(): RecoveryGuidance | null {
    return this.lastFailure?.guidance ?? null;
  }

  /**
   * Verifies the current step. The next step is presented only after this passes
   * (Requirement 1.2). A verifier that throws counts as a failure.
   */
  async verifyCurrent(): Promise<StepOutcome> {
    const step = this.currentStep();
    if (!step) throw new Error("setup is already complete");
    if (this.running) throw new Error("a step verification is already running");
    this.running = true;
    let result: StepVerification;
    try {
      result = await this.verifiers[step]!();
    } catch {
      result = { passed: false };
    } finally {
      this.running = false;
    }
    if (result.passed) {
      this.verified.push(step);
      this.lastFailure = null;
      return { step, passed: true, guidance: null };
    }
    const guidance = setupGuidance(step, result.correctiveAction);
    this.lastFailure = { step, guidance };
    return { step, passed: false, guidance };
  }

  /** Starts over, e.g. after the phone is unplugged or replaced. */
  reset(): void {
    this.verified = [];
    this.lastFailure = null;
  }
}
