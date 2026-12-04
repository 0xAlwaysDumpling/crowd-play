/**
 * Result_Classifier (Requirements 8.4, 9.2 to 9.4). Pure: exactly one Action_Result
 * from the evidence. A successful device response alone is never "succeeded".
 */
import type { AdapterErrorCode, CommandReceipt, Observation } from "@phone-harness/adapter-contract";
import type { ActionResult } from "./models.js";

export interface ClassifierInput {
  /** False when the Fresh_Observation before execution could not be obtained. */
  readonly freshObservationObtained: boolean;
  /** The command's outcome: a receipt, or an adapter error that means it was not sent. */
  readonly command: { readonly receipt: CommandReceipt } | { readonly error: AdapterErrorCode } | null;
  readonly stopEngagedMidFlight: boolean;
  readonly before: Observation | null;
  readonly after: Observation | null;
  /** Did the after observation show the expected change? Null when it could not be judged. */
  readonly expectedChangeVerified: boolean | null;
}

/** Adapter errors returned instead of a receipt: the command was refused before it was sent. */
const NOT_SENT: ReadonlySet<AdapterErrorCode> = new Set([
  "unsupported-operation",
  "not-owner",
  "stop-engaged",
  "command-in-flight",
  "device-unreachable",
]);

export function classifyResult(i: ClassifierInput): ActionResult {
  if (!i.freshObservationObtained) return "failed";
  if (!i.command) return "failed";
  if ("error" in i.command) {
    // An "unknown" error gives no proof either way.
    return NOT_SENT.has(i.command.error) ? "failed" : "uncertain";
  }
  const { receipt } = i.command;
  if (receipt.confirmation === "definitively-failed") return "failed";
  if (i.stopEngagedMidFlight && receipt.confirmation !== "confirmed") return "uncertain";
  if (i.after && i.expectedChangeVerified === true) return "succeeded";
  return "uncertain";
}

/**
 * Phase 1 expectation for direct controls: the screen changed. Templates (Phase 2)
 * supply their own success checks.
 */
export function screenChanged(before: Observation | null, after: Observation | null): boolean | null {
  if (!before || !after) return null;
  if (before.fingerprint !== after.fingerprint) return true;
  // The UI tree can miss system overlays; the pixels below the status bar cannot.
  return before.pixelHash !== undefined && after.pixelHash !== undefined && before.pixelHash !== after.pixelHash;
}
