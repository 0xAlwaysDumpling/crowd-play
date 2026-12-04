// TypeScript client for the Python SideTap bridge (separate process boundary).
import { createSideTapAdapter } from "./adapter.js";

export * from "./adapter.js";
export * from "./transport.js";
export * from "./mjpeg.js";

/**
 * Device_Adapter implementations available in Phase 1 (Requirements 2.2, 14.4).
 * SideTap is the only one. agent-device is not offered.
 */
export const PHASE1_DEVICE_ADAPTERS = Object.freeze({ sidetap: createSideTapAdapter });
export type Phase1DeviceAdapterId = keyof typeof PHASE1_DEVICE_ADAPTERS;
