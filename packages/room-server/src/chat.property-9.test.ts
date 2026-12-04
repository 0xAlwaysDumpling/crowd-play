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
  type Settings,
} from "@phone-harness/core";
import { RoomServer } from "./server.js";

const owner: OwnerIdentity = { kind: "room", id: "r1" };
const MIN_INTERVAL_MS = 1000;

/** A RoomServer driven by a FakeClock, never listening on a port. */
async function chatServer(clock: FakeClock) {
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const settings: Settings = { ...DEFAULT_SETTINGS, chatMute: false };
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => settings),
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
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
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
/** Calls the server's private router with a fake request and response. */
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

/** Delays cluster around the 1 s boundary so both sides of it get exercised. */
const delayMs = fc.oneof(
  fc.integer({ min: 0, max: 2500 }),
  fc.constantFrom(0, 1, 998, 999, 1000, 1001),
);

/** A send: which viewer, how long after the previous send, and whether the body is valid. */
const send = (viewers: number) =>
  fc.record({ viewer: fc.integer({ min: 0, max: viewers - 1 }), delay: delayMs, valid: fc.boolean() });

const scenario = fc
  .integer({ min: 1, max: 3 })
  .chain((viewers) => fc.record({ viewers: fc.constant(viewers), sends: fc.array(send(viewers), { minLength: 1, maxLength: 30 }) }));

describe("Feature: platform-redesign, Property 9: Chat rate limit", () => {
  /** **Validates: Requirements 15.4** */
  it("Feature: platform-redesign, Property 9: a send is accepted only when at least 1 s has passed since that viewer's last accepted send", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ viewers, sends }) => {
        const clock = new FakeClock(1_000_000);
        const rs = await chatServer(clock);
        const base = new URL(rs.startRoom("https://example.test")).pathname;
        const keys: string[] = [];
        for (let i = 0; i < viewers; i++) {
          const joined = await call(rs, "POST", `${base}/join`, { name: `V${i}` });
          keys.push((JSON.parse(joined.body) as { viewerKey: string }).viewerKey);
        }

        // Model: per viewer, the time of the last accepted send.
        const lastAccepted: (number | null)[] = keys.map(() => null);
        let accepted = 0;
        for (const s of sends) {
          clock.advance(s.delay);
          const now = clock.now();
          const last = lastAccepted[s.viewer]!;
          const allowed = last === null || now - last >= MIN_INTERVAL_MS;
          const body = s.valid ? { kind: "text", text: "hi" } : { kind: "text", text: "   " };
          const res = await call(rs, "POST", `${base}/chat`, body, { "x-viewer-key": keys[s.viewer]! });

          // The rate limit is checked before the body, so a fast invalid send is also a 429.
          const expected = !allowed ? 429 : s.valid ? 200 : 400;
          expect(res.status).toBe(expected);
          if (expected === 200) {
            lastAccepted[s.viewer] = now;
            accepted++;
          }
        }
        expect(rs.chatEntries()).toHaveLength(accepted);
        await rs.endRoom();
      }),
      { numRuns: 150 },
    );
  });
});
