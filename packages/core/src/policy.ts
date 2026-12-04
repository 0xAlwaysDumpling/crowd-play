/**
 * Policy_Engine (Requirements 6.1 to 6.6). Checks the Host's allowed actions, the
 * ownership state, and STOP. The verdict never depends on the Admission_Mode, and
 * Agent_Tasks get exactly the same checks.
 */
import { type DeviceAdapter, type OwnerIdentity, sameOwner } from "@phone-harness/adapter-contract";
import type { ActionParameters, ActionRequest, PolicyVerdict, Settings } from "./models.js";

export const MAX_TEXT_LENGTH = 500;
export const MAX_INSTRUCTION_LENGTH = 2000;
const MAX_COORD = 10_000;

export interface PolicyContext {
  readonly settings: Settings;
  /** Current owner reported by the Device_Adapter. */
  readonly owner: OwnerIdentity | null;
  readonly stopEngaged: boolean;
}

const reject = (reason: string): PolicyVerdict => ({ accepted: false, reason });
const accept: PolicyVerdict = { accepted: true };

function validCoord(n: unknown): boolean {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= MAX_COORD;
}

/** Rejects malformed parameters from Viewers (trust boundary). */
export function validateParams(p: ActionParameters): string | null {
  switch (p.kind) {
    case "tap":
      return validCoord(p.point?.x) && validCoord(p.point?.y) ? null : "The tap position is not on the screen.";
    case "swipe":
      if (![p.from?.x, p.from?.y, p.to?.x, p.to?.y].every(validCoord)) return "The swipe is not on the screen.";
      return Number.isFinite(p.durationMs) && p.durationMs > 0 && p.durationMs <= 5000 ? null : "The swipe duration is not allowed.";
    case "text":
      return typeof p.value === "string" && p.value.length > 0 && p.value.length <= MAX_TEXT_LENGTH
        ? null
        : `Text must be 1 to ${MAX_TEXT_LENGTH} characters.`;
    case "agent-task":
      return typeof p.instruction === "string" && p.instruction.trim().length > 0 && p.instruction.length <= MAX_INSTRUCTION_LENGTH
        ? null
        : `Instructions must be 1 to ${MAX_INSTRUCTION_LENGTH} characters.`;
    default:
      return "That action is not recognized.";
  }
}

const KIND_LABEL: Record<ActionParameters["kind"], string> = {
  tap: "Tapping",
  swipe: "Swiping",
  text: "Typing",
  "agent-task": "Asking the AI",
};

/** Pure decision, so it can be tested without a device. */
export function decidePolicy(req: ActionRequest, room: OwnerIdentity, ctx: PolicyContext): PolicyVerdict {
  if (ctx.stopEngaged) return reject("The host paused the room.");
  const kind = req.params?.kind;
  if (!kind || !(kind in KIND_LABEL)) return reject("That action is not recognized.");
  if (!ctx.settings.allowedActions.includes(kind)) return reject(`${KIND_LABEL[kind]} is not allowed in this room.`);
  const invalid = validateParams(req.params);
  if (invalid) return reject(invalid);
  if (!sameOwner(ctx.owner, room)) return reject("The room does not have control of the phone right now.");
  return accept;
}

export class PolicyEngine {
  constructor(
    private readonly adapter: DeviceAdapter,
    private readonly room: OwnerIdentity,
    private readonly settings: () => Settings,
  ) {}

  /** Reads ownership and STOP from the adapter, failing closed when either is unknown. */
  async check(req: ActionRequest): Promise<PolicyVerdict> {
    const [own, stop] = await Promise.all([this.adapter.getOwnership(), this.adapter.getStopState()]);
    if (!stop.ok) return reject("The phone's STOP state is unknown, so input is blocked.");
    if (!own.ok) return reject("The phone's control state is unknown, so input is blocked.");
    return decidePolicy(req, this.room, { settings: this.settings(), owner: own.value.owner, stopEngaged: stop.value });
  }
}
