/**
 * Outside-network reachability probe (Requirement 4.6). It resolves the public
 * hostname with public DNS resolvers, refuses private or tailnet addresses, and
 * connects to that public address, so the request goes through the provider's public
 * edge the way an outside Viewer's would. The Room answers REACHABILITY_PATH with a
 * one-time token, which proves the response came from this Room.
 *
 * Limit: the request still starts on the Host's Mac. It shows the public edge serves
 * the Room; it cannot rule out a firewall that blocks only some outside networks.
 *
 * Tailscale Funnel: Funnel's public ingress does not answer a request that starts on
 * the node it forwards to (TCP connects, TLS never completes), though outside visitors
 * get through. For a *.ts.net address that gets no answer, the probe asks once more
 * with the system resolver, which reaches the same Funnel through the tailnet. The
 * one-time token still proves the Room answered through Funnel.
 */
import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import { REACHABILITY_PATH, type ReachabilityProbe } from "@phone-harness/sharing-contract";

const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];

/** True for loopback, private, link-local, CGNAT/tailnet, and other non-public IPv4/IPv6. */
export function isNonPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a = 0, b = 0] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("fd7a:115c:a1e0");
}

export interface PublicPathProbeOptions {
  readonly resolve?: (host: string) => Promise<string[]>;
  readonly timeoutMs?: number;
}

async function publicResolve(host: string): Promise<string[]> {
  const r = new Resolver({ timeout: 5000, tries: 2 });
  r.setServers(PUBLIC_RESOLVERS);
  const v4 = await r.resolve4(host).catch(() => [] as string[]);
  return v4.length ? v4 : r.resolve6(host).catch(() => [] as string[]);
}

export class PublicPathProbe implements ReachabilityProbe {
  private readonly resolve: (host: string) => Promise<string[]>;
  private readonly timeoutMs: number;

  constructor(options: PublicPathProbeOptions = {}) {
    this.resolve = options.resolve ?? publicResolve;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async probe(publicUrlBase: string, expectedToken: string): Promise<{ reachable: boolean; detail?: string }> {
    let url: URL;
    try {
      url = new URL(REACHABILITY_PATH, publicUrlBase);
    } catch {
      return { reachable: false, detail: "The public address is not a valid URL" };
    }
    if (url.protocol !== "https:") return { reachable: false, detail: "The public address is not HTTPS" };
    const addrs = (await this.resolve(url.hostname)).filter((ip) => !isNonPublicAddress(ip));
    const ip = addrs[0];
    if (!ip) return { reachable: false, detail: "Public DNS has no public address for this hostname yet" };
    // From this Mac a Funnel's public ingress never answers (see above), so do not wait long on it.
    const funnel = url.hostname.endsWith(".ts.net");
    const viaPublic = await this.get(url, expectedToken, ip, funnel ? Math.min(6000, this.timeoutMs) : this.timeoutMs);
    if (viaPublic.reachable || !viaPublic.noAnswer || !funnel) return strip(viaPublic);
    return strip(await this.get(url, expectedToken, null, this.timeoutMs));
  }

  /** One GET of the reachability path, to `ip` when given, else to whatever the system resolves. */
  private get(url: URL, expectedToken: string, ip: string | null, timeoutMs: number): Promise<{ reachable: boolean; detail?: string; noAnswer?: boolean }> {
    return new Promise((resolve) => {
      const req = request(
        {
          host: ip ?? url.hostname,
          servername: url.hostname,
          port: url.port ? Number(url.port) : 443,
          path: url.pathname,
          method: "GET",
          headers: { Host: url.hostname, "User-Agent": "phone-harness-reachability" },
          timeout: timeoutMs,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => {
            if (body.length < 16_384) body += c;
          });
          res.on("end", () => {
            if (res.statusCode === 200 && body.trim() === expectedToken) resolve({ reachable: true });
            else {
              // ngrok names its own refusals (e.g. ERR_NGROK_xxxx) in a header and in the page.
              const header = res.headers["ngrok-error-code"];
              const code = (typeof header === "string" ? header : null) ?? /ERR_NGROK_\d+/.exec(body)?.[0] ?? null;
              const from = code ? `, ngrok error ${code}` : "";
              resolve({ reachable: false, detail: `The public address answered, but not with this Room (HTTP ${res.statusCode}${from})` });
            }
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", () => resolve({ reachable: false, detail: "No answer from the public address", noAnswer: true }));
      req.end();
    });
  }
}

function strip(r: { reachable: boolean; detail?: string }): { reachable: boolean; detail?: string } {
  return r.detail ? { reachable: r.reachable, detail: r.detail } : { reachable: r.reachable };
}
