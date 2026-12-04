import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChatError, RoomClient } from "./api";

// A minimal stand-in for the Room server's chat routes, to check the client's wire format.
let server: Server;
let base = "";
const seen: { path: string; key: string | undefined; body: string }[] = [];
const replies = new Map<string, [number, unknown]>();

function handle(req: IncomingMessage, res: ServerResponse): void {
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    seen.push({ path: req.url ?? "", key: req.headers["x-viewer-key"] as string | undefined, body });
    const [status, json] = replies.get(req.url ?? "") ?? [404, { error: "Not found" }];
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(json));
  });
}

beforeAll(async () => {
  const store = new Map<string, string>([["vk:/x", "unused"]]);
  globalThis.sessionStorage ??= {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as unknown as Storage;
  server = createServer(handle);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/r/tok`;
  sessionStorage.setItem(`vk:${base}`, "key-1");
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("RoomClient chat", () => {
  it("sends a chat message with the viewer key and returns the entry", async () => {
    const entry = { id: 7, name: "Ana", at: 1, kind: "reaction", text: "🔥" };
    replies.set("/r/tok/chat", [200, { entry }]);
    const out = await new RoomClient(base).sendChat("reaction", "🔥");
    expect(out).toEqual(entry);
    const req = seen.at(-1)!;
    expect(req.key).toBe("key-1");
    expect(JSON.parse(req.body)).toEqual({ kind: "reaction", text: "🔥" });
  });

  it("throws a ChatError with the reason when chat is muted", async () => {
    replies.set("/r/tok/chat", [403, { error: "chat-muted", message: "The host has turned chat off." }]);
    const err = await new RoomClient(base).sendChat("text", "hi").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect((err as ChatError).reason).toBe("chat-muted");
    expect((err as ChatError).message).toBe("The host has turned chat off.");
  });

  it("notifies a saved shot with an empty body", async () => {
    replies.set("/r/tok/shot-saved", [200, { entry: { id: 8, name: "Ana", at: 2, kind: "notice", text: "Ana saved a screenshot" } }]);
    const out = await new RoomClient(base).notifyShotSaved();
    expect(out?.kind).toBe("notice");
    expect(seen.at(-1)!.body).toBe("");
  });

  it("reports screenshots turned off and rate limits as typed reasons", async () => {
    replies.set("/r/tok/shot-saved", [403, { error: "screenshots-off", message: "The host has turned screenshots off." }]);
    await expect(new RoomClient(base).notifyShotSaved()).rejects.toMatchObject({ reason: "screenshots-off", status: 403 });
    replies.set("/r/tok/shot-saved", [429, { error: "Slow down a little." }]);
    await expect(new RoomClient(base).notifyShotSaved()).rejects.toMatchObject({ reason: "rate-limited", message: "Slow down a little." });
  });

  it("reports a network failure", async () => {
    const err = await new RoomClient("http://127.0.0.1:1/r/tok").sendChat("text", "hi").catch((e: unknown) => e);
    expect((err as ChatError).reason).toBe("network");
  });
});
