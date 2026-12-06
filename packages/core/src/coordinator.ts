/**
 * Coordinator: the serialized per-Room action pipeline (Requirements 6.1, 8.1 to 8.4,
 * 9.1 to 9.6, 11.6, 12.1). Stages run in this order for every request:
 *
 *   gate -> policy -> admission -> fresh observation -> staleness check ->
 *   execute -> after observation -> classify -> record
 *
 * With a ScreenWatch on the live screen, the "fresh observation" is the last one when
 * the live screen shows nothing changed since it was taken, and the after observation
 * waits for the screen to stop moving instead of polling on a timer.
 *
 * Fast path: a direct tap, swipe or text with a live screen skips both UI reads. The
 * fresh observation is the live frame: the request is refused when the screen changed
 * shortly before it arrived (the friend could not have seen the new screen) or while it
 * waited in line. The after observation is the frame once the screen stops moving, and
 * the UI is read in the background when the room goes quiet.
 *
 * One request runs at a time, in order of receipt. The phone is reached only through
 * the Device_Adapter (Requirement 2.3).
 */
import {
  type AdapterErrorCode,
  type AdapterResult,
  type Clock,
  type CommandReceipt,
  type DeviceAdapter,
  FRAME_PIXEL_HASH_PREFIX,
  type Observation,
  type OwnerIdentity,
} from "@phone-harness/adapter-contract";
import type { AdmissionController } from "./admission.js";
import { classifyResult, screenChanged } from "./classifier.js";
import type { ScreenMark, ScreenSnapshot, ScreenWatch } from "./frame-watch.js";
import type { RoomHolds } from "./holds.js";
import { type ActionParameters, type ActionRequest, type ActionResult, type ProofRecord, foregroundApp } from "./models.js";
import type { PolicyEngine } from "./policy.js";

/** Turns an Agent_Task into one concrete control from the current observation (task 11.1). */
export interface AgentPlanner {
  plan(
    instruction: string,
    observation: Observation,
  ): Promise<{ readonly ok: true; readonly action: Exclude<ActionParameters, { kind: "agent-task" }> } | { readonly ok: false; readonly reason: string }>;
}

/** Phase 2 Templates replace the default "screen changed" expectation. */
export type ExpectationCheck = (req: ActionRequest, before: Observation, after: Observation) => boolean | null;

/** The longest a command waits for a background look already in flight. */
const LOOK_WAIT_MAX_MS = 6000;

export type RejectStage = "gate" | "policy" | "admission" | "screen-changed" | "agent" | "approval" | "unsupported-screen";

/** Per-request options used by Phase 2 Templates. */
export interface SubmitOptions {
  /** Checked on the fresh observation; false pauses the action as an unsupported screen. */
  readonly precondition?: (o: Observation) => boolean;
  /** Replaces the default "screen changed" success check. */
  readonly expectation?: (before: Observation, after: Observation) => boolean | null;
  /** Resolves true when the Host approves. Awaited before the fresh observation and execution. */
  readonly approval?: () => Promise<boolean>;
}

export type SubmitOutcome =
  | { readonly status: "rejected"; readonly stage: RejectStage; readonly reason: string; readonly currentFingerprint?: string }
  | { readonly status: "completed"; readonly result: ActionResult; readonly proof: ProofRecord };

export type CoordinatorEvent =
  | { readonly type: "rejected"; readonly viewerId: string; readonly requestId: string; readonly stage: RejectStage; readonly reason: string }
  | { readonly type: "result"; readonly viewerId: string; readonly proof: ProofRecord }
  | { readonly type: "uncertain"; readonly viewerId: string; readonly requestId: string; readonly message: string }
  | {
      readonly type: "observation";
      readonly fingerprint: string;
      readonly timestamp: number;
      readonly screenSize?: { readonly width: number; readonly height: number };
      readonly keyboardVisible?: boolean;
      /** The app on screen, when the phone says. */
      readonly app?: string;
    }
  | { readonly type: "device-problem"; readonly code: AdapterErrorCode }
  /** The command is about to be sent: friends can see where, before the result is known. */
  | { readonly type: "executing"; readonly viewerId: string; readonly requestId: string; readonly action: Exclude<ActionParameters, { kind: "agent-task" }> }
  /** The command came back; the result is being checked. */
  | { readonly type: "executed"; readonly viewerId: string; readonly requestId: string };

export interface ProofSink {
  save(record: ProofRecord): Promise<void>;
}

export interface CoordinatorDeps {
  readonly adapter: DeviceAdapter;
  readonly room: OwnerIdentity;
  readonly holds: RoomHolds;
  readonly policy: PolicyEngine;
  readonly admission: AdmissionController;
  readonly proofs: ProofSink;
  readonly clock: Clock;
  readonly planner?: AgentPlanner | null;
  readonly expectation?: ExpectationCheck;
  readonly onEvent?: (e: CoordinatorEvent) => void;
  /**
   * After a command, the screen may still be animating (iOS Control Center slides in
   * over about half a second). If the first after-look shows no expected change, look
   * again up to `retries` times, `delayMs` apart. Never resends the command.
   */
  readonly settle?: { readonly retries: number; readonly delayMs: number; readonly sleep?: (ms: number) => Promise<void> };
  /**
   * The live screen. When set, the after-look waits for the screen to stop moving, and a
   * request reuses the last observation when the screen has not changed since it.
   */
  readonly watch?: ScreenWatch | null;
  /** Longest a reused observation may be. Default 15 s. */
  readonly reuseObservationMs?: number;
  /**
   * Fast path for direct controls (needs a watch with snapshots). A change on the live
   * screen within this many ms before a request arrived refuses it: the friend's view
   * lags the phone by about this much. Default 600. Set `fastPath: false` to turn it off.
   */
  readonly staleGraceMs?: number;
  readonly fastPath?: boolean;
  /**
   * Quiet time after an action before the UI is read in the background. Default 400. A
   * function is asked each time (the phone platform can change while the app runs).
   */
  readonly backgroundLookMs?: number | (() => number);
}

/** Milliseconds from receipt to each step of an action, for tuning (Phase 3). */
export interface ActionTimings {
  /** Waiting in line and the checks before the screen check. */
  readonly startedMs: number;
  /** The screen was checked (a live frame or a UI read). */
  readonly checkedMs: number;
  /** The command was sent and came back. */
  readonly sentMs: number | null;
  /** The screen stopped moving and the result was judged. */
  readonly settledMs: number | null;
  /** "frames" when the live screen was used, "ui" when the UI was read. */
  readonly path: "frames" | "ui";
}

export const UNCERTAIN_MESSAGE =
  "We could not confirm what happened on the phone. Nothing will be retried. Look at the screen before trying again.";

/** 'Ask AI "open Settings"': what was asked, shown to everyone and kept in history. */
function askLabel(instruction: string): string {
  const flat = instruction.replace(/\s+/g, " ").trim();
  return `Ask AI "${flat.length > 80 ? `${flat.slice(0, 79)}…` : flat}"`;
}

export function describeAction(p: ActionParameters): string {
  switch (p.kind) {
    case "tap":
      return `Tap at (${Math.round(p.point.x)}, ${Math.round(p.point.y)})`;
    case "swipe":
      return `Swipe from (${Math.round(p.from.x)}, ${Math.round(p.from.y)}) to (${Math.round(p.to.x)}, ${Math.round(p.to.y)})`;
    case "text": {
      // The room shows what was typed (host history and friends' chat). Long text is cut.
      const flat = p.value.replace(/\s+/g, " ").trim();
      return `Type "${flat.length > 60 ? `${flat.slice(0, 59)}…` : flat}"`;
    }
    case "agent-task":
      return askLabel(p.instruction);
  }
}

export class Coordinator {
  private chain: Promise<unknown> = Promise.resolve();
  private planner: AgentPlanner | null;
  /** The newest observation and the live screen when it was taken, while still reusable. */
  private last: { readonly observation: Observation; readonly mark: ScreenMark } | null = null;
  /** The newest UI read, for the text parts of fast-path proofs. */
  private lastUi: Observation | null = null;
  /** Requests queued or running. */
  private pending = 0;
  /** Bumped when a command is sent, so a background UI read started earlier is dropped. */
  private commandGen = 0;
  /** When the room last sent a command to the phone. */
  private lastSentAt = Number.NEGATIVE_INFINITY;
  private lookTimer: ReturnType<typeof setTimeout> | null = null;
  private looking = false;
  /** The background look in flight, so a command can wait for it instead of colliding. */
  private lookDone: Promise<void> | null = null;

  constructor(private readonly d: CoordinatorDeps) {
    this.planner = d.planner ?? null;
  }

  setPlanner(planner: AgentPlanner | null): void {
    this.planner = planner;
  }

  /**
   * Queues a request. The admission ticket is taken now, at receipt, so a mode change
   * while earlier requests run applies only to later requests (Requirement 5.6).
   */
  submit(req: ActionRequest, options: SubmitOptions = {}): Promise<SubmitOutcome> {
    const ticket = this.d.admission.ticket(req.viewerId);
    this.pending++;
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.lookTimer = null;
    const run = this.chain.then(() => this.process(req, ticket, options)).finally(() => {
      this.pending--;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Takes a Fresh_Observation outside any request, e.g. after an uncertain result or
   * when a failure clears. Success clears the "fresh observation required" hold.
   */
  refresh(): Promise<Observation | null> {
    const run = this.chain.then(async () => {
      const r = await this.look();
      if (!r.ok) {
        this.emit({ type: "device-problem", code: r.error.code });
        return null;
      }
      this.d.holds.observationSucceeded();
      this.emitObservation(r.value);
      return r.value;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Waits for everything queued so far. */
  idle(): Promise<void> {
    return this.chain.then(() => undefined);
  }

  /**
   * One observation through the adapter. The live screen is marked first, so a change
   * while the observation runs makes it unusable for reuse.
   */
  private async look(): Promise<AdapterResult<Observation>> {
    const mark = this.d.watch?.mark() ?? null;
    const r = await this.d.adapter.observe(this.d.room);
    this.last = r.ok && mark ? { observation: r.value, mark } : null;
    if (r.ok) this.lastUi = r.value;
    return r;
  }

  /** Stops the background UI read timer. */
  dispose(): void {
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.lookTimer = null;
  }

  /**
   * Reads the UI once the room is quiet, so the keyboard state, the app on screen and the
   * fingerprint keep up after fast-path actions. Never delays a request: it runs beside
   * the queue, and its result is dropped if a command was sent meanwhile.
   */
  private scheduleBackgroundLook(): void {
    if (this.lookTimer) clearTimeout(this.lookTimer);
    this.lookTimer = setTimeout(() => {
      this.lookTimer = null;
      if (this.pending > 0 || this.looking) return;
      const gen = this.commandGen;
      this.looking = true;
      this.lookDone = this.d.adapter
        .observe(this.d.room)
        .then((r) => {
          if (!r.ok || gen !== this.commandGen) return;
          this.lastUi = r.value;
          this.emitObservation(r.value);
        })
        .catch(() => undefined)
        .finally(() => {
          this.looking = false;
          this.lookDone = null;
        });
    }, this.lookDelay());
    (this.lookTimer as { unref?: () => void }).unref?.();
  }

  private lookDelay(): number {
    const ms = this.d.backgroundLookMs;
    return (typeof ms === "function" ? ms() : ms) ?? 400;
  }

  /** The live screen, when a request can use the fast path. */
  private fastSnapshot(req: ActionRequest, options: SubmitOptions): ScreenSnapshot | null {
    const w = this.d.watch;
    if (this.d.fastPath === false || !w?.snapshot || !w.lastChangeAt) return null;
    if (req.params.kind === "agent-task" || options.precondition || options.expectation || this.d.expectation) return null;
    return w.snapshot();
  }

  /** A frame as an observation. The text parts come from the newest UI read. */
  private frameObservation(s: ScreenSnapshot): Observation {
    const ui = this.lastUi;
    return {
      screenshot: s.data,
      uiSummary: ui?.uiSummary ?? "",
      fingerprint: `${FRAME_PIXEL_HASH_PREFIX}${s.mark.hash}`,
      timestamp: s.at,
      ...(ui?.screenSize ? { screenSize: ui.screenSize } : {}),
      pixelHash: `${FRAME_PIXEL_HASH_PREFIX}${s.mark.hash}`,
    };
  }

  private lastMark(): ScreenMark | null {
    return this.last?.mark ?? null;
  }

  /** The last observation, if the live screen proves nothing has changed since (Requirement 8.1). */
  private reusable(): Observation | null {
    const last = this.last;
    const watch = this.d.watch;
    if (!last || !watch) return null;
    if (this.d.clock.now() - last.observation.timestamp > (this.d.reuseObservationMs ?? 15_000)) return null;
    return watch.unchangedSince(last.mark) ? last.observation : null;
  }

  private emit(e: CoordinatorEvent): void {
    try {
      this.d.onEvent?.(e);
    } catch {
      // A broken listener must not break the pipeline.
    }
  }

  private emitObservation(o: Observation): void {
    this.emit({
      type: "observation",
      fingerprint: o.fingerprint,
      timestamp: o.timestamp,
      ...(o.screenSize ? { screenSize: o.screenSize } : {}),
      ...(o.keyboardVisible !== undefined ? { keyboardVisible: o.keyboardVisible } : {}),
      ...((app) => (app ? { app } : {}))(foregroundApp(o.uiSummary)),
    });
  }

  private reject(req: ActionRequest, stage: RejectStage, reason: string, currentFingerprint?: string): SubmitOutcome {
    this.emit({ type: "rejected", viewerId: req.viewerId, requestId: req.id, stage, reason });
    return currentFingerprint === undefined
      ? { status: "rejected", stage, reason }
      : { status: "rejected", stage, reason, currentFingerprint };
  }

  private async process(
    req: ActionRequest,
    ticket: ReturnType<AdmissionController["ticket"]>,
    options: SubmitOptions,
  ): Promise<SubmitOutcome> {
    const startedAt = this.d.clock.now();
    // 1. Gate: STOP, crash, Takeover, failure, or a required fresh observation. On the
    // fast path a live frame is the fresh look.
    let blocked = this.d.holds.blockedReason();
    if (blocked?.flag === "uncertain" && this.fastSnapshot(req, options)) {
      this.d.holds.observationSucceeded();
      blocked = this.d.holds.blockedReason();
    }
    if (blocked) return this.reject(req, "gate", blocked.message);

    // 2. Policy, always before admission (Requirement 6.1).
    const verdict = await this.d.policy.check(req);
    if (!verdict.accepted) return this.reject(req, "policy", verdict.reason);

    // 3. Admission under the mode captured at receipt.
    const decision = this.d.admission.decide(ticket);
    if (!decision.accepted) return this.reject(req, "admission", decision.reason);
    if (req.params.kind === "agent-task" && !this.planner) {
      return this.reject(req, "agent", "No AI provider is set up for this room.");
    }
    // Host approval, when required, before anything touches the phone (Requirement 13.6).
    if (options.approval) {
      const approved = await options.approval().catch(() => false);
      if (!approved) return this.reject(req, "approval", "The host did not approve this action.");
      const after = this.d.holds.blockedReason();
      if (after) return this.reject(req, "gate", after.message);
    }
    const admittedAt = this.d.clock.now();

    const snap = this.fastSnapshot(req, options);
    if (snap && req.params.kind !== "agent-task") return this.processFast(req, req.params, snap, admittedAt, startedAt);

    // 4. Fresh observation after admission, before execution (Requirement 8.1). The last
    // one counts when the live screen shows nothing changed since it was taken.
    const reused = this.reusable();
    const fresh: AdapterResult<Observation> = reused ? { ok: true, value: reused } : await this.look();
    if (!fresh.ok) {
      this.emit({ type: "device-problem", code: fresh.error.code });
      return this.complete(req, admittedAt, {
        before: null,
        after: null,
        result: classifyResult({
          freshObservationObtained: false,
          command: null,
          stopEngagedMidFlight: false,
          before: null,
          after: null,
          expectedChangeVerified: null,
        }),
        description: describeAction(req.params),
      });
    }
    const before = fresh.value;
    this.d.holds.observationSucceeded();
    const checkedAt = this.d.clock.now();

    // 5. Staleness: the Viewer must have acted on this screen (Requirement 8.3).
    if (before.fingerprint !== req.viewerFingerprint) {
      this.emitObservation(before);
      return this.reject(req, "screen-changed", "The screen changed before your action ran. Try again.", before.fingerprint);
    }

    // Template precondition on the current screen (Requirement 13.3).
    if (options.precondition && !options.precondition(before)) {
      return this.reject(req, "unsupported-screen", "This control does not apply to the screen the phone is showing.", before.fingerprint);
    }

    // Agent tasks become one concrete control, planned from this observation.
    let action: Exclude<ActionParameters, { kind: "agent-task" }>;
    if (req.params.kind === "agent-task") {
      const planned = await this.planner!.plan(req.params.instruction, before).catch(() => ({ ok: false as const, reason: "The AI could not plan an action." }));
      if (!planned.ok) {
        // Recorded like any action, so everyone sees the question and why nothing happened.
        return this.complete(req, admittedAt, {
          before,
          after: null,
          result: "failed",
          description: `${describeAction(req.params)} → no action: ${planned.reason}`,
        });
      }
      action = planned.action;
    } else {
      action = req.params;
    }

    // 6. Execute once. Never retried.
    const stopBefore = this.d.holds.snapshot().stop;
    this.emit({ type: "executing", viewerId: req.viewerId, requestId: req.id, action });
    // Whatever the command does, the screen it was planned on is no longer proven current.
    this.last = null;
    this.commandGen++;
    const sent = await this.execute(action);
    const sentAt = this.d.clock.now();
    this.emit({ type: "executed", viewerId: req.viewerId, requestId: req.id });
    const stopEngagedMidFlight = !stopBefore && this.d.holds.snapshot().stop;
    const command: { receipt: CommandReceipt } | { error: AdapterErrorCode } = sent.ok
      ? { receipt: sent.value }
      : { error: sent.error.code };

    // 7. After observation, unless the command definitely did not run.
    const check: ExpectationCheck = options.expectation
      ? (_r, b, a) => options.expectation!(b, a)
      : this.d.expectation ?? ((_r, b, a) => screenChanged(b, a));
    const ran = sent.ok && sent.value.confirmation !== "definitively-failed";
    let after: Observation | null = null;
    let expectedChangeVerified: boolean | null = null;
    if (ran) {
      const settle = this.d.settle ?? { retries: 2, delayMs: 600 };
      const sleep = settle.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      const watch = this.d.watch ?? null;
      for (let attempt = 0; attempt <= settle.retries; attempt++) {
        // With the live screen: look once it stops moving. Without: look now, then on a timer.
        if (watch) await watch.waitUntilStill({ minMs: attempt === 0 ? 300 : 150 });
        else if (attempt > 0) await sleep(settle.delayMs);
        const a = await this.look();
        if (!a.ok) {
          this.emit({ type: "device-problem", code: a.error.code });
          break;
        }
        after = a.value;
        expectedChangeVerified = check(req, before, after);
        if (expectedChangeVerified === true) break;
        // Still since that look: another look would read the same screen.
        const mark = this.lastMark();
        if (watch && mark && watch.unchangedSince(mark)) break;
      }
    }

    // 8. Classify from evidence only.
    const result = classifyResult({
      freshObservationObtained: true,
      command,
      stopEngagedMidFlight,
      before,
      after,
      expectedChangeVerified,
    });
    const description =
      req.params.kind === "agent-task" ? `${describeAction(req.params)} → ${describeAction(action)}` : describeAction(req.params);
    const at = (t: number) => Math.max(0, t - req.receivedAt);
    const timings: ActionTimings = { startedMs: at(startedAt), checkedMs: at(checkedAt), sentMs: at(sentAt), settledMs: at(this.d.clock.now()), path: "ui" };
    return this.complete(req, admittedAt, { before, after, result, description, timings });
  }

  private async processFast(
    req: ActionRequest,
    action: Exclude<ActionParameters, { kind: "agent-task" }>,
    snap: ScreenSnapshot,
    admittedAt: number,
    startedAt: number,
  ): Promise<SubmitOutcome> {
    const watch = this.d.watch!;
    // An earlier action was sent after this request arrived, or so shortly before that the
    // friend was still looking at the old screen, and the screen moved since: the touch was
    // aimed at a screen that is gone, so drop it. A screen that moves on its own (a video,
    // a spinner, a list still coasting) never refuses a touch, or nothing could be tapped.
    const changedAt = watch.lastChangeAt!();
    if (this.lastSentAt > req.receivedAt - (this.d.staleGraceMs ?? 600) && changedAt >= this.lastSentAt) {
      return this.reject(req, "screen-changed", "Screen changed, tap again.");
    }
    this.d.holds.observationSucceeded();
    const before = this.frameObservation(snap);
    const checkedAt = this.d.clock.now();

    const stopBefore = this.d.holds.snapshot().stop;
    this.emit({ type: "executing", viewerId: req.viewerId, requestId: req.id, action });
    this.last = null;
    this.commandGen++;
    const sent = await this.execute(action);
    const sentAt = this.d.clock.now();
    this.emit({ type: "executed", viewerId: req.viewerId, requestId: req.id });
    const stopEngagedMidFlight = !stopBefore && this.d.holds.snapshot().stop;
    const command: { receipt: CommandReceipt } | { error: AdapterErrorCode } = sent.ok ? { receipt: sent.value } : { error: sent.error.code };

    let after: Observation | null = null;
    let expectedChangeVerified: boolean | null = null;
    if (sent.ok && sent.value.confirmation !== "definitively-failed") {
      await watch.waitUntilStill({ minMs: 300, maxMs: 1500 });
      const now = watch.snapshot?.() ?? null;
      if (now) {
        after = this.frameObservation(now);
        // Any change on the live screen since the command was sent is the phone reacting.
        expectedChangeVerified = now.mark.seq !== snap.mark.seq;
      }
    }
    const result = classifyResult({ freshObservationObtained: true, command, stopEngagedMidFlight, before, after, expectedChangeVerified });
    const at = (t: number) => Math.max(0, t - req.receivedAt);
    const timings: ActionTimings = {
      startedMs: at(startedAt),
      checkedMs: at(checkedAt),
      sentMs: at(sentAt),
      settledMs: after ? at(this.d.clock.now()) : null,
      path: "frames",
    };
    const out = await this.complete(req, admittedAt, { before, after, result, description: describeAction(req.params), timings });
    this.scheduleBackgroundLook();
    return out;
  }

  private async execute(a: Exclude<ActionParameters, { kind: "agent-task" }>): Promise<AdapterResult<CommandReceipt>> {
    // A phone serves one request at a time (WebDriverAgent does), and the iPhone bridge
    // refuses a command while a read holds it: the touch failed at once, unsent. Wait for
    // a background look already under way, up to a bound, then send.
    if (this.lookDone) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.lookDone, new Promise<void>((r) => (timer = setTimeout(r, LOOK_WAIT_MAX_MS)))]);
      clearTimeout(timer);
    }
    this.lastSentAt = this.d.clock.now();
    switch (a.kind) {
      case "tap":
        return this.d.adapter.tap(this.d.room, a.point);
      case "swipe":
        return this.d.adapter.swipe(this.d.room, { from: a.from, to: a.to, durationMs: a.durationMs });
      case "text":
        return this.d.adapter.text(this.d.room, a.value);
    }
  }

  // 9. Record proof, notify, and gate the next action on a fresh observation if uncertain.
  private async complete(
    req: ActionRequest,
    admittedAt: number,
    r: { before: Observation | null; after: Observation | null; result: ActionResult; description: string; timings?: ActionTimings },
  ): Promise<SubmitOutcome> {
    const proof: ProofRecord = {
      requestId: req.id,
      description: r.description,
      before: r.before,
      after: r.after,
      timestamp: admittedAt,
      result: r.result,
      elapsedMs: r.after ? r.after.timestamp - admittedAt : null,
      ...(r.timings ? { timings: r.timings } : {}),
    };
    if (r.result === "uncertain") {
      this.d.holds.markUncertain();
      // An uncertain outcome needs a real look before anything else runs.
      this.last = null;
    }
    // Everyone hears the result first; writing the proof to disk can follow.
    this.emit({ type: "result", viewerId: req.viewerId, proof });
    if (r.result === "uncertain") {
      this.emit({ type: "uncertain", viewerId: req.viewerId, requestId: req.id, message: UNCERTAIN_MESSAGE });
    }
    // A frame-only observation has no UI fingerprint to share; the background read follows.
    if (r.after && r.timings?.path !== "frames") this.emitObservation(r.after);
    try {
      await this.d.proofs.save(proof);
    } catch {
      // Losing a proof file must not hide the result from the Host and Viewer.
    }
    return { status: "completed", result: r.result, proof };
  }
}
