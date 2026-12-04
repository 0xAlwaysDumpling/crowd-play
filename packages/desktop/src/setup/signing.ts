/**
 * Finds the Apple developer teams this Mac can sign with, so the Host can pick one
 * instead of looking up a Team ID. Read-only: it lists certificates in the login
 * keychain and keeps only those with a usable signing identity (private key present,
 * not expired, not revoked).
 *
 * The Team ID is the certificate subject's OU field. It is not the ID in parentheses
 * in the certificate name ("Apple Development: Name (ABC123)"), which identifies the
 * person, not the team.
 */
import { X509Certificate } from "node:crypto";
import type { ProcessRunner } from "./processes.js";

export interface SigningTeam {
  readonly teamId: string;
  /** Team or person name from the certificate, e.g. "Jane Doe" or "Acme Inc." */
  readonly name: string;
  /** Latest expiry among this team's usable certificates (ISO date). */
  readonly expires: string;
}

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

function subjectFields(subject: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of subject.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).replace(/\\,/g, ",");
  }
  return out;
}

/** Parses `security find-identity -v -p codesigning`: SHA-1 hashes of usable identities. */
export function parseValidIdentities(text: string): Set<string> {
  return new Set([...text.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"/gm)].map((m) => m[1]!));
}

/** Combines certificate PEMs with the usable identity hashes into one entry per team. */
export function teamsFromCertificates(pemText: string, validSha1: ReadonlySet<string>, now = new Date()): SigningTeam[] {
  const teams = new Map<string, SigningTeam>();
  for (const pem of pemText.match(PEM) ?? []) {
    let cert: X509Certificate;
    try {
      cert = new X509Certificate(pem);
    } catch {
      continue;
    }
    if (!validSha1.has(cert.fingerprint.replace(/:/g, "").toUpperCase())) continue;
    const expires = new Date(cert.validTo);
    if (!(expires > now)) continue;
    const f = subjectFields(cert.subject);
    const teamId = f.OU;
    if (!teamId || !/^[A-Z0-9]{10}$/.test(teamId)) continue;
    const prev = teams.get(teamId);
    if (!prev || new Date(prev.expires) < expires) {
      teams.set(teamId, { teamId, name: f.O ?? f.CN ?? teamId, expires: expires.toISOString() });
    }
  }
  return [...teams.values()].sort((a, b) => a.name.localeCompare(b.name) || a.teamId.localeCompare(b.teamId));
}

export async function detectSigningTeams(runner: ProcessRunner): Promise<SigningTeam[]> {
  const [identities, certs] = await Promise.all([
    runner.run("security", ["find-identity", "-v", "-p", "codesigning"], { timeoutMs: 15_000 }),
    runner.run("security", ["find-certificate", "-a", "-c", "Apple Development", "-p"], { timeoutMs: 15_000 }),
  ]);
  if (identities.code !== 0 || certs.code !== 0) return [];
  return teamsFromCertificates(certs.stdout, parseValidIdentities(identities.stdout));
}

/**
 * A bundle id unique to this Host. Apple requires it to be unique across all apps, so
 * it includes the Mac user name and the team. Lowercase letters, digits, dots, dashes.
 */
export function suggestBundleId(userName: string, teamId: string | null): string {
  const user = userName.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 20) || "host";
  const team = teamId ? `.${teamId.toLowerCase()}` : "";
  return `com.${user}.phoneharness${team}`;
}
