/** Requirement 7.8: tell the Host who controls the phone. */
import type { OwnershipState } from "@phone-harness/adapter-contract";

export function ownershipLabel(state: OwnershipState | null, takeover: boolean): string {
  if (takeover) return "You (the host) have control";
  if (!state) return "Unknown: the phone connection is not answering";
  const o = state.owner;
  if (!o) return "Nobody is controlling the phone";
  switch (o.kind) {
    case "room":
      return state.commandInFlight ? "Viewers are controlling the phone (an action is running)" : "Viewers are controlling the phone";
    case "agent":
      return "An AI agent tool is controlling the phone";
    case "host":
      return "You (the host) have control";
  }
}
