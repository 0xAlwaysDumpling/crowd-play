/**
 * Phase 2 Template engine (Requirements 13.1 to 13.6). A Template is data: it lists
 * deterministic controls with a screen precondition, a success check, and an optional
 * approval requirement. Controls never call an AI_Provider; an unsupported screen is
 * paused, and offered as an Agent_Task only when the Host enabled agent fallback.
 * Every control runs through the same Coordinator pipeline (policy, ownership,
 * fresh observation, proof).
 */
import type { Observation } from "@phone-harness/adapter-contract";
import type { Coordinator, SubmitOutcome } from "./coordinator.js";
import type { ActionParameters, ActionRequest } from "./models.js";
import { validateParams } from "./policy.js";

/** Declarative screen test, evaluated against an observation. Data only: no code. */
export interface ScreenMatcher {
  /** Every string must appear in the UI summary. */
  readonly allOf?: readonly string[];
  /** No string may appear in the UI summary. */
  readonly noneOf?: readonly string[];
}

export type DeterministicAction = Exclude<ActionParameters, { kind: "agent-task" }>;

export interface TemplateControl {
  readonly id: string;
  readonly label: string;
  readonly action: DeterministicAction;
  readonly precondition: ScreenMatcher;
  /** Checked on the after observation. The screen must also have changed. */
  readonly success: ScreenMatcher;
  readonly requiresApproval: boolean;
  /** Instruction used if the Host enabled agent fallback and the screen is unsupported. */
  readonly fallbackInstruction?: string;
}

export interface Template {
  readonly id: string;
  readonly app: string;
  readonly controls: readonly TemplateControl[];
}

export function matches(m: ScreenMatcher, o: Observation): boolean {
  const text = o.uiSummary;
  return (m.allOf ?? []).every((s) => text.includes(s)) && !(m.noneOf ?? []).some((s) => text.includes(s));
}

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const strings = (v: unknown, max = 20): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.length <= max && v.every((s) => typeof s === "string" && s.length > 0 && s.length <= 200) ? (v as string[]) : null;

function parseMatcher(v: unknown): ScreenMatcher | null {
  const o = (v ?? {}) as Record<string, unknown>;
  const allOf = strings(o.allOf);
  const noneOf = strings(o.noneOf);
  if (!allOf || !noneOf) return null;
  return { allOf, noneOf };
}

/** Validates untrusted template JSON. Throws with a reason on anything unexpected. */
export function parseTemplate(raw: unknown): Template {
  const t = raw as Record<string, unknown>;
  if (!t || typeof t.id !== "string" || !ID.test(t.id)) throw new Error("template id must be lowercase letters, digits, and dashes");
  if (typeof t.app !== "string" || !t.app || t.app.length > 100) throw new Error("template app name is required");
  if (!Array.isArray(t.controls) || t.controls.length === 0 || t.controls.length > 100) throw new Error("template needs 1 to 100 controls");
  const seen = new Set<string>();
  const controls = t.controls.map((c: Record<string, unknown>, i: number): TemplateControl => {
    const where = `control ${i + 1}`;
    if (typeof c.id !== "string" || !ID.test(c.id) || seen.has(c.id)) throw new Error(`${where}: id is missing, invalid, or repeated`);
    seen.add(c.id);
    if (typeof c.label !== "string" || !c.label || c.label.length > 100) throw new Error(`${where}: label is required`);
    const action = c.action as ActionParameters;
    if (!action || action.kind === "agent-task" || !["tap", "swipe", "text"].includes(action.kind)) {
      throw new Error(`${where}: action must be a tap, swipe, or text control; templates never call AI`);
    }
    const invalid = validateParams(action);
    if (invalid) throw new Error(`${where}: ${invalid}`);
    const precondition = parseMatcher(c.precondition);
    const success = parseMatcher(c.success);
    if (!precondition || !success) throw new Error(`${where}: precondition and success must be lists of text`);
    if (c.requiresApproval !== undefined && typeof c.requiresApproval !== "boolean") throw new Error(`${where}: requiresApproval must be true or false`);
    if (c.fallbackInstruction !== undefined && (typeof c.fallbackInstruction !== "string" || c.fallbackInstruction.length > 500)) {
      throw new Error(`${where}: fallbackInstruction must be text`);
    }
    return {
      id: c.id,
      label: c.label,
      action,
      precondition,
      success,
      requiresApproval: c.requiresApproval === true,
      ...(typeof c.fallbackInstruction === "string" ? { fallbackInstruction: c.fallbackInstruction } : {}),
    };
  });
  return { id: t.id, app: t.app, controls };
}

export interface FallbackOffer {
  readonly templateId: string;
  readonly controlId: string;
  readonly instruction: string;
}

export type TemplateOutcome =
  | SubmitOutcome
  | { readonly status: "unsupported-screen"; readonly reason: string; readonly fallback: FallbackOffer | null };

export interface TemplateEngineDeps {
  readonly coordinator: Coordinator;
  /** Asks the Host to approve a control. Resolves false on deny or timeout. */
  readonly requestApproval: (control: TemplateControl, viewerId: string) => Promise<boolean>;
  readonly agentFallbackEnabled: () => boolean;
  readonly now: () => number;
  readonly newId: () => string;
}

export class TemplateEngine {
  private active: Template | null = null;

  constructor(private readonly d: TemplateEngineDeps) {}

  setActive(template: Template | null): void {
    this.active = template;
  }

  activeTemplate(): Template | null {
    return this.active;
  }

  /** Runs one control. Never calls an AI_Provider (Requirement 13.2). */
  async run(viewerId: string, controlId: string, viewerFingerprint: string): Promise<TemplateOutcome> {
    const t = this.active;
    const control = t?.controls.find((c) => c.id === controlId);
    if (!t || !control) return { status: "rejected", stage: "policy", reason: "That control is not in the active template." };
    const req: ActionRequest = { id: this.d.newId(), viewerId, params: control.action, viewerFingerprint, receivedAt: this.d.now() };
    const outcome = await this.d.coordinator.submit(req, {
      precondition: (o) => matches(control.precondition, o),
      // Success needs the expected screen AND a real change; otherwise the result is uncertain or failed.
      expectation: (before, after) => before.fingerprint !== after.fingerprint && matches(control.success, after),
      ...(control.requiresApproval ? { approval: () => this.d.requestApproval(control, viewerId) } : {}),
    });
    if (outcome.status === "rejected" && outcome.stage === "unsupported-screen") {
      const fallback =
        this.d.agentFallbackEnabled() && control.fallbackInstruction
          ? { templateId: t.id, controlId: control.id, instruction: control.fallbackInstruction }
          : null;
      return { status: "unsupported-screen", reason: outcome.reason, fallback };
    }
    return outcome;
  }

  /**
   * Accepts a fallback offer as an Agent_Task. It goes through the same policy, so it
   * still needs "Ask the AI" allowed and a configured provider (Requirement 13.4).
   */
  runFallback(viewerId: string, offer: FallbackOffer, viewerFingerprint: string): Promise<SubmitOutcome> {
    if (!this.d.agentFallbackEnabled()) {
      return Promise.resolve({ status: "rejected", stage: "agent", reason: "Agent fallback is turned off." });
    }
    return this.d.coordinator.submit({
      id: this.d.newId(),
      viewerId,
      params: { kind: "agent-task", instruction: offer.instruction },
      viewerFingerprint,
      receivedAt: this.d.now(),
    });
  }
}
