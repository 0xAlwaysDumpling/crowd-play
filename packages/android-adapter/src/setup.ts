/**
 * Android setup verifiers and recovery probe (Requirements 15.2 to 15.4, 15.7, 15.8).
 * Developer options and USB debugging cannot be read until the phone is authorized,
 * so the first two steps pass once the phone shows up in `adb devices` in any state.
 */
import type { PhoneIdentity, SetupVerifiers, StepVerification } from "@phone-harness/core";
import { type AdbDevice, type AdbExec, parseAdbDevices } from "./adb.js";

const pass: StepVerification = { passed: true };
const failWith = (correctiveAction?: string): StepVerification =>
  correctiveAction === undefined ? { passed: false } : { passed: false, correctiveAction };

export class AndroidSetup {
  private selected: AdbDevice | null = null;
  private identity: PhoneIdentity | null = null;

  constructor(
    private readonly adb: AdbExec,
    private readonly pinnedSerial?: string,
    /** Reports whether an Android phone is on the USB bus at all, without adb. */
    private readonly usbScan?: () => Promise<boolean | null>,
  ) {}

  serial(): string | null {
    return this.selected?.serial ?? null;
  }

  phoneIdentity(): PhoneIdentity | null {
    return this.identity;
  }

  verifiers(): SetupVerifiers {
    return {
      "android-developer-options": () => this.verifySeen(),
      "android-usb-debugging": () => this.verifySeen(),
      "android-usb-connected": () => this.verifyUsb(),
      "android-usb-authorized": () => this.verifyAuthorized(),
    };
  }

  /** For the Recovery manager: listed over USB and authorized. Null when adb does not answer. */
  async isConnected(): Promise<boolean | null> {
    if (!this.selected) return null;
    const list = await this.list();
    if (!list) return null;
    const d = list.find((x) => x.serial === this.selected?.serial);
    return !!d && d.usb && d.state === "device";
  }

  async stop(): Promise<void> {}

  /**
   * Whether the screen stays on while the phone is plugged in. Rooms pause whenever
   * the phone locks, and a 30 s screen timeout locks it between friends' actions.
   * Returns null when it cannot be read.
   */
  async screenAwake(): Promise<{ stayOn: boolean; timeoutMs: number | null } | null> {
    const serial = this.selected?.serial;
    if (!serial) return null;
    const [stay, timeout] = await Promise.all([
      this.adb(["-s", serial, "shell", "settings", "get", "global", "stay_on_while_plugged_in"], 10_000),
      this.adb(["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"], 10_000),
    ]);
    if (stay.code !== 0) return null;
    const v = Number(stay.stdout.toString("utf8").trim());
    const t = Number(timeout.stdout.toString("utf8").trim());
    // Bit 1 = AC, 2 = USB, 4 = wireless. USB is what a shared phone uses.
    return { stayOn: Number.isInteger(v) && (v & 2) !== 0, timeoutMs: Number.isFinite(t) && t > 0 ? t : null };
  }

  /** Turns on "Stay awake" for every charger type. Only called when the Host clicks it. */
  async keepScreenAwake(): Promise<boolean> {
    const serial = this.selected?.serial;
    if (!serial) return false;
    const r = await this.adb(["-s", serial, "shell", "settings", "put", "global", "stay_on_while_plugged_in", "7"], 10_000);
    return r.code === 0 && (await this.screenAwake())?.stayOn === true;
  }

  /** Android has no runner to restart. */
  async restartRunner(): Promise<boolean> {
    return (await this.isConnected()) === true;
  }

  private async list(): Promise<AdbDevice[] | null> {
    const r = await this.adb(["devices", "-l"], 15_000);
    if (r.code !== 0) return null;
    const all = parseAdbDevices(r.stdout.toString("utf8"));
    return this.pinnedSerial ? all.filter((d) => d.serial === this.pinnedSerial) : all.filter((d) => !d.serial.startsWith("emulator-"));
  }

  private async one(): Promise<{ device: AdbDevice } | { fail: StepVerification }> {
    const list = await this.list();
    if (!list) return { fail: failWith("This Mac's Android tools did not answer. Install Android platform tools (brew install android-platform-tools), then try again.") };
    if (list.length > 1) return { fail: failWith("More than one Android phone is connected. Unplug the ones you are not sharing.") };
    const d = list[0];
    if (!d) {
      const plugged = await this.usbScan?.().catch(() => null);
      return {
        fail: plugged
          ? failWith("Your phone is plugged in, but USB debugging is off. Turn on Developer options and USB debugging (steps below).")
          : failWith(),
      };
    }
    return { device: d };
  }

  private async verifySeen(): Promise<StepVerification> {
    const r = await this.one();
    if ("fail" in r) return r.fail;
    this.selected = r.device;
    return pass;
  }

  private async verifyUsb(): Promise<StepVerification> {
    const r = await this.one();
    if ("fail" in r) return r.fail;
    this.selected = r.device;
    return r.device.usb ? pass : failWith("The phone is connected over Wi-Fi debugging. Plug it in with a USB cable instead.");
  }

  private async verifyAuthorized(): Promise<StepVerification> {
    const r = await this.one();
    if ("fail" in r) return r.fail;
    this.selected = r.device;
    if (r.device.state === "unauthorized") return failWith();
    if (r.device.state !== "device") return failWith("The phone is not ready yet. Unplug it, plug it back in, unlock it, and try again.");
    const prop = async (name: string) => {
      const p = await this.adb(["-s", r.device.serial, "shell", "getprop", name], 10_000);
      return p.code === 0 ? p.stdout.toString("utf8").trim() : "";
    };
    const [maker, model, version] = await Promise.all([prop("ro.product.manufacturer"), prop("ro.product.model"), prop("ro.build.version.release")]);
    const name = model ? (maker && !model.toLowerCase().startsWith(maker.toLowerCase()) ? `${maker} ${model}` : model) : r.device.model ?? "Android phone";
    this.identity = { model: name, iosVersion: version || "unknown", platform: "android" };
    return pass;
  }
}
