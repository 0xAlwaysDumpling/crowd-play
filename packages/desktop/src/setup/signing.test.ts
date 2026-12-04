import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseValidIdentities, suggestBundleId, teamsFromCertificates } from "./signing.js";

let dir = "";
let pemA = "";
let pemB = "";
let pemExpired = "";
const sha1 = (pem: string) => new X509Certificate(pem).fingerprint.replace(/:/g, "");

/** Self-signed certificates shaped like Apple Development certificates. */
function makeCert(name: string, subject: string, days: number): string {
  const key = join(dir, `${name}.key`);
  const crt = join(dir, `${name}.pem`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", String(days), "-subj", subject], { stdio: "ignore" });
  return readFileSync(crt, "utf8");
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "signing-"));
  pemA = makeCert("a", "/UID=AAA/CN=Apple Development: Jane Doe (PERSON1234)/OU=TEAMAAAAAA/O=Jane Doe/C=US", 365);
  pemB = makeCert("b", "/UID=BBB/CN=Apple Development: Jane Doe (PERSON5678)/OU=TEAMBBBBBB/O=Acme\\, Inc./C=US", 365);
  pemExpired = makeCert("c", "/UID=CCC/CN=Apple Development: Old (PERSON0000)/OU=TEAMCCCCCC/O=Old Team/C=US", 1);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("signing team detection", () => {
  it("reads the Team ID from OU, not the person ID in the name, and only for usable identities", () => {
    const valid = new Set([sha1(pemA), sha1(pemB), sha1(pemExpired)]);
    const teams = teamsFromCertificates([pemA, pemB, pemExpired].join("\n"), valid, new Date(Date.now() + 3 * 86_400_000));
    expect(teams.map((t) => [t.teamId, t.name])).toEqual([
      ["TEAMBBBBBB", "Acme, Inc."],
      ["TEAMAAAAAA", "Jane Doe"],
    ]);
  });

  it("skips certificates without a usable identity (no private key or revoked)", () => {
    expect(teamsFromCertificates(pemA + pemB, new Set([sha1(pemB)]))).toHaveLength(1);
    expect(teamsFromCertificates(pemA, new Set())).toEqual([]);
  });

  it("parses security find-identity output", () => {
    const out = `  1) A3BD72762BC1027DE94D394A047BBD107B293B3E "Apple Development: j@x.com (H33CJAV893)"\n  2) F8BBAF8A3630D89A5C83F0A74DC224032418BB5C "Developer ID Application: X (932XV4G67Z)"\n     2 valid identities found\n`;
    expect([...parseValidIdentities(out)]).toEqual(["A3BD72762BC1027DE94D394A047BBD107B293B3E", "F8BBAF8A3630D89A5C83F0A74DC224032418BB5C"]);
  });

  it("suggests a safe, unique-looking bundle id", () => {
    expect(suggestBundleId("Johnny", "49SKK29B59")).toBe("com.johnny.phoneharness.49skk29b59");
    expect(suggestBundleId("j.o hn!", null)).toBe("com.john.phoneharness");
    expect(suggestBundleId("", null)).toBe("com.host.phoneharness");
  });
});
