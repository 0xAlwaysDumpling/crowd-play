// Requirement 7.6: Room_Rules changed through updateSettings apply to a live room right away.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeDeviceAdapter } from "@phone-harness/adapter-contract";
import type { AdmissionController } from "@phone-harness/core";
import type { RoomServer } from "@phone-harness/room-server";
import { FakeReachabilityProbe } from "@phone-harness/sharing-contract";
import type { ProcessRunner, RunResult } from "../setup/processes.js";
import { AppController } from "./controller.js";

// controller.test.ts uses 8781 and android.test.ts 8782; test files run in parallel.
const ROOM_PORT = 8793;

/** Every host command succeeds and nothing long-running starts. */
const host: ProcessRunner = {
  run: async (): Promise<RunResult> => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
  start: () => ({ onLine: () => {}, exited: new Promise(() => {}), kill: () => {} }),
};

/** A minimal ServerResponse that collects what the room writes, including the SSE stream. */
function fakeRes() {
  const r = {
    status: 0,
    body: "",
    headersSent: false,
    writeHead(status: number) {
      r.status = status;
      r.headersSent = true;
      return r;
    },
    write(chunk: string) {
      r.body += chunk;
      return true;
    },
    end(chunk?: string) {
      if (chunk) r.body += chunk;
    },
    on: () => r,
  };
  return r;
}

/** Calls the room's request router directly, so no socket is needed for Viewer requests. */
async function call(rs: RoomServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    url: path,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}

function sseEvents(body: string, name: string): Record<string, unknown>[] {
  return [...body.matchAll(new RegExp(`event: ${name}\\ndata: (.*)\\n\\n`, "g"))].map((m) => JSON.parse(m[1]!));
}

let dir = "";
let controller: AppController | null = null;
afterEach(async () => {
  await controller?.shutdown();
  controller = null;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * A controller with a fake phone and a live room with one connected Viewer. The room link is
 * issued on the controller's RoomServer directly, which skips the sharing checks that
 * startRoom needs. AppController.create binds the room server, so it gets its own port.
 */
async function liveRoom() {
  dir = mkdtempSync(join(tmpdir(), "live-rules-"));
  controller = await AppController.create({
    dataDir: dir,
    repoRoot: dir,
    runner: host,
    adapter: new FakeDeviceAdapter(),
    probe: new FakeReachabilityProbe(),
    roomPort: ROOM_PORT,
  });
  const inner = controller as unknown as { room: RoomServer; admission: AdmissionController };
  const room = inner.room;
  const admission = inner.admission;
  const base = new URL(room.startRoom("https://example.test")).pathname;
  const { viewerKey } = JSON.parse((await call(room, "POST", `${base}/join`, { name: "Ana" })).body);
  const events = await call(room, "GET", `${base}/events?key=${encodeURIComponent(viewerKey)}`);
  expect(events.status).toBe(200);
  const turnDuration = () => (admission as unknown as { turnDurationMs: number }).turnDurationMs;
  return { c: controller, room, admission, events, turnDuration };
}

describe("AppController live Room_Rules (Requirement 7.6)", () => {
  it("applies a changed admission mode and turn length to the live room and broadcasts them", async () => {
    const { c, room, admission, events, turnDuration } = await liveRoom();
    const notify = vi.spyOn(room, "notifyRulesChanged");
    const start = (await c.state()).settings;
    const mode = start.admissionMode === "turn" ? "anarchy" : "turn";
    expect(sseEvents(events.body, "rules")).toHaveLength(1);

    await c.updateSettings({ admissionMode: mode, turnDurationMs: 45_000 });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(admission.currentMode()).toBe(mode);
    expect(turnDuration()).toBe(45_000);
    const rules = sseEvents(events.body, "rules");
    expect(rules).toHaveLength(2);
    expect(rules[1]).toMatchObject({ admissionMode: mode, turnDurationMs: 45_000 });
    expect(sseEvents(events.body, "state").at(-1)).toMatchObject({ mode, turnDurationMs: 45_000 });
  });

  it("broadcasts a rule that the admission controller does not hold", async () => {
    const { c, room, events } = await liveRoom();
    const notify = vi.spyOn(room, "notifyRulesChanged");

    await c.updateSettings({ chatMute: true, allowedActions: ["tap"] });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(sseEvents(events.body, "rules").at(-1)).toMatchObject({ chatMute: true, allowedActions: ["tap"] });
    expect(sseEvents(events.body, "state").at(-1)).toMatchObject({ allowed: ["tap"] });
  });

  it("does not notify Viewers when only a non-rule setting changes", async () => {
    const { c, room, admission, events, turnDuration } = await liveRoom();
    const notify = vi.spyOn(room, "notifyRulesChanged");
    const setMode = vi.spyOn(admission, "setMode");
    const setTurn = vi.spyOn(admission, "setTurnDuration");
    const before = events.body;

    await c.updateSettings({ historyDays: 7 });

    expect((await c.state()).settings.historyDays).toBe(7);
    expect(notify).not.toHaveBeenCalled();
    expect(setMode).not.toHaveBeenCalled();
    expect(setTurn).not.toHaveBeenCalled();
    expect(sseEvents(events.body, "rules")).toHaveLength(sseEvents(before, "rules").length);
    expect(turnDuration()).toBe((await c.state()).settings.turnDurationMs);
  });
});
