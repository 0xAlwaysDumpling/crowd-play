// Language decision (see README.md): all new components are TypeScript.
// Property tests run at least 100 iterations by default (requirement: Testing Strategy).
import fc from "fast-check";

export const MIN_PBT_RUNS = 100;

fc.configureGlobal({ numRuns: MIN_PBT_RUNS });
