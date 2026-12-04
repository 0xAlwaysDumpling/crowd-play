/**
 * Detects an Android phone on the Mac's USB bus without adb, from `ioreg`. Used to tell
 * "plugged in but USB debugging is off" apart from "not plugged in".
 */
import type { ProcessRunner } from "./processes.js";

/** USB vendor IDs of common Android phone makers (decimal, as ioreg prints them). */
export const ANDROID_VENDOR_IDS = new Set([
  0x04e8, // Samsung
  0x18d1, // Google
  0x22b8, // Motorola
  0x2717, // Xiaomi
  0x2a70, // OnePlus
  0x12d1, // Huawei
  0x22d9, // OPPO
  0x2d95, // vivo
  0x0fce, // Sony
  0x1004, // LG
  0x0bb4, // HTC
  0x2ae5, // Fairphone
  0x2b0e, // Nothing (via LeTV/Le)
  0x1ebf, // Nothing
]);

export function ioregHasAndroid(text: string): boolean {
  if (/"USB Product Name" = "[^"]*Android[^"]*"/i.test(text)) return true;
  for (const m of text.matchAll(/"idVendor" = (\d+)/g)) if (ANDROID_VENDOR_IDS.has(Number(m[1]))) return true;
  return false;
}

export function macUsbHasAndroid(runner: ProcessRunner): () => Promise<boolean | null> {
  return async () => {
    const r = await runner.run("ioreg", ["-p", "IOUSB", "-l", "-w", "0"], { timeoutMs: 10_000 });
    return r.code === 0 ? ioregHasAndroid(r.stdout) : null;
  };
}
