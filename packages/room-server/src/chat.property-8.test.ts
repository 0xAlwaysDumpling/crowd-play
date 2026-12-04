import { Readable } from "node:stream";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
} from "@phone-harness/core";
import { CHAT_MAX_LENGTH, RoomServer } from "./server.js";

// Minimal router harness: drives the private `route()` with a fake request and response, no port.
async function setup(clock: FakeClock) {
  const room: OwnerIdentity = { kind: "room", id: "r8" };
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, room, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const settings = { ...DEFAULT_SETTINGS, chatMute: false };
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room,
    holds,
    policy: new PolicyEngine(adapter, room, () => settings),
    admission,
    proofs: { save: async () => {} },
    clock: systemClock,
    onEvent: (e) => ref.rs?.handleCoordinatorEvent(e),
  });
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => null,
    settings: () => settings,
    exposure: { reachabilityToken: () => "probe", endRoom: async () => null },
    clock,
  });
  ref.rs = rs;
  return rs;
}

interface FakeRes {
  status: number;
  body: string;
  headersSent: boolean;
  writeHead(status: number): FakeRes;
  write(chunk: string): boolean;
  end(chunk?: string): void;
  on(): FakeRes;
}
function fakeRes(): FakeRes {
  const r: FakeRes = {
    status: 0,
    body: "",
    headersSent: false,
    writeHead(status) {
      r.status = status;
      r.headersSent = true;
      return r;
    },
    write(chunk) {
      r.body += chunk;
      return true;
    },
    end(chunk) {
      if (chunk) r.body += chunk;
    },
    on: () => r,
  };
  return r;
}
async function call(rs: RoomServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<FakeRes> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    url: path,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}

// Every character `String.prototype.trim` strips (ECMAScript WhiteSpace + LineTerminator).
const TRIMMED_WS = [" ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u1680", "\u2000", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff"];
// Content pieces of varied UTF-16 widths: ASCII, BMP letters, combining marks, astral emoji, ZWJ/modifier sequences,
// plus characters trim does NOT strip (zero-width space, NUL), and inner whitespace.
const PIECES = ["a", "Z", "7", "é", "e\u0301", "中", "ß", "😂", "🔥", "👍🏽", "👩‍💻", "\u200b", "\u0000", "<b>", " ", "\u3000"];

const padding = fc.array(fc.constantFrom(...TRIMMED_WS), { maxLength: 12 }).map((a) => a.join(""));
const freeCore = fc.array(fc.constantFrom(...PIECES), { maxLength: 200 }).map((a) => a.join(""));
// Cores pinned to an exact UTF-16 length around the 300 boundary (may end in a lone surrogate half).
const boundaryCore = fc
  .tuple(fc.integer({ min: CHAT_MAX_LENGTH - 5, max: CHAT_MAX_LENGTH + 5 }), fc.array(fc.constantFrom(...PIECES), { maxLength: 150 }))
  .map(([n, parts]) => {
    const s = parts.join("");
    return s.length >= n ? s.slice(0, n) : s + "x".repeat(n - s.length);
  });
const chatText = fc
  .tuple(padding, fc.oneof(freeCore, boundaryCore, fc.constant("")), padding)
  .map(([l, core, r]) => l + core + r);

describe("Feature: platform-redesign, Property 8: Chat text validation", () => {
  it("Feature: platform-redesign, Property 8: accepts a text message iff its trimmed length is 1..300, storing the trimmed text", async () => {
    // **Validates: Requirements 15.3**
    const clock = new FakeClock(1_000_000);
    const rs = await setup(clock);
    const base = new URL(rs.startRoom("https://example.test")).pathname;
    const { viewerKey } = JSON.parse((await call(rs, "POST", `${base}/join`, { name: "Ana" })).body);
    let accepted = 0;
    let rejected = 0;

    await fc.assert(
      fc.asyncProperty(chatText, async (text) => {
        clock.advance(1000); // keep clear of the 1 s chat rate limit
        const before = rs.chatEntries().at(-1); // the buffer caps at 100, so compare the newest entry
        const res = await call(rs, "POST", `${base}/chat`, { kind: "text", text }, { "x-viewer-key": viewerKey });
        const trimmed = text.trim();
        // The design defines length as `trimmed.length` (UTF-16 code units).
        const valid = trimmed.length >= 1 && trimmed.length <= CHAT_MAX_LENGTH;
        if (valid) {
          accepted++;
          expect(res.status).toBe(200);
          const { entry } = JSON.parse(res.body);
          expect(entry).toMatchObject({ kind: "text", name: "Ana", text: trimmed });
          expect(rs.chatEntries().at(-1)).toEqual(entry);
        } else {
          rejected++;
          expect(res.status).toBe(400);
          expect(rs.chatEntries().at(-1)).toEqual(before);
        }
      }),
      { numRuns: 300 },
    );

    expect(accepted).toBeGreaterThan(0);
    expect(rejected).toBeGreaterThan(0);
    await rs.endRoom();
  });
});
