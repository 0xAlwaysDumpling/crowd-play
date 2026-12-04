/**
 * Admission_Modes and turn management (Requirements 5.1 to 5.7).
 * The mode is captured when a request is received, so a later mode change only
 * affects requests received after it.
 */
import type { Clock } from "@phone-harness/adapter-contract";
import type { AdmissionDecision, AdmissionMode, TurnState } from "./models.js";
import { DEFAULT_ADMISSION_MODE } from "./models.js";

export const PHASE1_ADMISSION_MODES: readonly AdmissionMode[] = ["anarchy", "turn"];
export const MIN_TURN_MS = 5_000;
export const MAX_TURN_MS = 10 * 60_000;

export interface AdmissionTicket {
  readonly viewerId: string;
  readonly mode: AdmissionMode;
}

export class AdmissionController {
  private mode: AdmissionMode = DEFAULT_ADMISSION_MODE;
  private holder: string | null = null;
  private queue: string[] = [];
  private turnStartedAt: number | null = null;
  private cancelTimer: (() => void) | null = null;
  private readonly listeners = new Set<(t: TurnState) => void>();

  constructor(
    private readonly clock: Clock,
    private turnDurationMs: number,
  ) {
    this.setTurnDuration(turnDurationMs);
  }

  currentMode(): AdmissionMode {
    return this.mode;
  }

  turnState(): TurnState {
    return { holder: this.holder, queue: [...this.queue], turnStartedAt: this.turnStartedAt };
  }

  onTurnChange(fn: (t: TurnState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setMode(mode: AdmissionMode): void {
    if (!PHASE1_ADMISSION_MODES.includes(mode)) throw new Error(`unsupported admission mode: ${String(mode)}`);
    this.mode = mode;
    if (mode === "turn") this.ensureTurnRunning();
    else this.stopTimer();
  }

  setTurnDuration(ms: number): void {
    if (!Number.isFinite(ms) || ms < MIN_TURN_MS || ms > MAX_TURN_MS) {
      throw new Error(`turn duration must be between ${MIN_TURN_MS} and ${MAX_TURN_MS} ms`);
    }
    this.turnDurationMs = ms;
    if (this.mode === "turn" && this.holder) this.restartTimer();
  }

  /** Adds a Viewer to the turn order. The first Viewer gets the turn. */
  addViewer(viewerId: string): void {
    if (this.holder === viewerId || this.queue.includes(viewerId)) return;
    if (!this.holder) {
      this.holder = viewerId;
      this.startTurn();
    } else {
      this.queue.push(viewerId);
      this.emit();
    }
  }

  removeViewer(viewerId: string): void {
    if (this.holder === viewerId) {
      this.holder = null;
      this.advance(false);
    } else if (this.queue.includes(viewerId)) {
      this.queue = this.queue.filter((v) => v !== viewerId);
      this.emit();
    }
  }

  /** Call when the request is received: captures the mode in force at that moment. */
  ticket(viewerId: string): AdmissionTicket {
    return { viewerId, mode: this.mode };
  }

  /** Decides admission under the mode captured in the ticket. */
  decide(ticket: AdmissionTicket): AdmissionDecision {
    if (ticket.mode === "anarchy") return { accepted: true };
    if (this.holder === ticket.viewerId) return { accepted: true };
    return { accepted: false, reason: "It is not your turn yet." };
  }

  dispose(): void {
    this.stopTimer();
    this.listeners.clear();
  }

  // ---- internals -----------------------------------------------------------

  /** Passes the turn to the next waiting Viewer; the old holder goes to the back. */
  private advance(requeueHolder: boolean): void {
    const previous = this.holder;
    const next = this.queue.shift() ?? null;
    if (next === null) {
      // Nobody is waiting: the current holder keeps the turn.
      this.holder = previous;
    } else {
      if (requeueHolder && previous) this.queue.push(previous);
      this.holder = next;
    }
    this.startTurn();
  }

  private startTurn(): void {
    this.turnStartedAt = this.holder ? this.clock.now() : null;
    this.restartTimer();
    this.emit();
  }

  private ensureTurnRunning(): void {
    if (this.holder && !this.cancelTimer) this.restartTimer();
  }

  private restartTimer(): void {
    this.stopTimer();
    if (this.mode !== "turn" || !this.holder) return;
    this.cancelTimer = this.clock.setTimer(this.turnDurationMs, () => {
      this.cancelTimer = null;
      this.advance(true);
    });
  }

  private stopTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private emit(): void {
    const t = this.turnState();
    for (const l of this.listeners) l(t);
  }
}
