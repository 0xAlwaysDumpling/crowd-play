import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CredentialStore, REDACTED, Redactor, createRedactingLogger, type SecretCipher } from "./index.js";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("CredentialStore", () => {
  it("stores secrets locally with owner-only permissions and lists metadata only", async () => {
    dir = join(mkdtempSync(join(tmpdir(), "cred-")), "data");
    const store = new CredentialStore(dir);
    const entry = await store.set("sharing-provider", "ngrok", "tok_123456");
    await store.set("ai-provider", "openai", "sk-abcdef");
    expect(entry).toEqual({ kind: "sharing-provider", providerId: "ngrok", secretRef: "sharing-provider/ngrok" });
    expect((statSync(dir).mode & 0o777).toString(8)).toBe("700");
    expect((statSync(join(dir, "credentials.bin")).mode & 0o777).toString(8)).toBe("600");
    expect(JSON.stringify(await store.list())).not.toContain("tok_123456");

    const reopened = new CredentialStore(dir);
    expect(await reopened.get("sharing-provider", "ngrok")).toBe("tok_123456");
    await reopened.delete("sharing-provider", "ngrok");
    expect(await new CredentialStore(dir).get("sharing-provider", "ngrok")).toBeNull();
  });

  it("uses the cipher for the file contents", async () => {
    dir = mkdtempSync(join(tmpdir(), "cred-"));
    const xor: SecretCipher = {
      encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
      decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
    };
    await new CredentialStore(dir, xor).set("ai-provider", "anthropic", "secret-value");
    expect(readFileSync(join(dir, "credentials.bin")).toString("utf8")).not.toContain("secret-value");
    expect(await new CredentialStore(dir, xor).get("ai-provider", "anthropic")).toBe("secret-value");
  });

  it("rejects unsafe provider ids", async () => {
    dir = mkdtempSync(join(tmpdir(), "cred-"));
    await expect(new CredentialStore(dir).set("ai-provider", "../x", "v")).rejects.toThrow();
  });
});

describe("Redactor", () => {
  it("removes secrets from logs, nested payloads, and overlapping values", () => {
    const r = new Redactor(["abc", "abcdef"]);
    expect(r.redact("token=abcdef and abc")).toBe(`token=${REDACTED} and ${REDACTED}`);
    expect(r.redactDeep({ detail: ["x abc y"], n: 1 })).toEqual({ detail: [`x ${REDACTED} y`], n: 1 });
    expect(r.containsSecret({ a: "abc" })).toBe(true);
    const lines: string[] = [];
    createRedactingLogger(r, (_l, line) => lines.push(line)).log("error", "ngrok failed", { stderr: "authtoken abcdef" });
    expect(lines.join()).not.toContain("abc");
  });
});
