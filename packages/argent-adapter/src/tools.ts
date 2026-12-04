/**
 * The Argent tool-server, behind a small interface so the adapter can be tested with
 * a fake. The real one uses Argent's Node SDK (`@swmansion/argent/client`), which
 * finds this install's local tool-server or starts one on 127.0.0.1.
 */

/** How a call ended. Only "refused" guarantees that nothing reached the phone. */
export type ArgentCall =
  | { readonly ok: true; readonly data: unknown }
  | {
      readonly ok: false;
      /**
       * - "refused": the tool-server rejected the call before running it (bad
       *   arguments, unknown tool, device claimed by another session, no app under
       *   automation). Nothing was sent to the phone.
       * - "unreachable": the tool-server could not be reached; nothing was sent.
       * - "unknown": the call may have run (timeout, dropped connection, tool error).
       */
      readonly kind: "refused" | "unreachable" | "unknown";
      /** Short, safe description. Never contains typed text or tokens. */
      readonly detail: string;
      /** Set when the target app registration was lost (tool-server restarted). */
      readonly noTarget?: boolean;
    };

export interface ArgentTools {
  call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<ArgentCall>;
}

/** Argent's own error when no app is under automation on a physical iPhone. */
const NO_TARGET = /no app is under automation/i;
/**
 * Messages the tool-server sends before it runs a tool. Kept narrow on purpose: an
 * error that might come after the gesture ran must stay "unknown", never "refused".
 */
const REFUSED = /^(\[Tool:[a-z-]+\] )?(Tool '[a-z-]+' is not supported on |Tool "[a-z-]+" not found)/;
/** Connection errors: the request never reached the tool-server. */
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ENOENT", "EHOSTUNREACH"]);

interface SdkError {
  readonly name?: string;
  readonly message?: string;
  readonly code?: string;
  readonly issues?: readonly unknown[];
  readonly cause?: { readonly code?: string };
}

/** Maps an error thrown by the SDK to an ArgentCall failure. Exported for tests. */
export function classifyArgentError(e: unknown, aborted: boolean): Extract<ArgentCall, { ok: false }> {
  if (aborted) return { ok: false, kind: "unknown", detail: "Argent did not answer in time" };
  const err = (typeof e === "object" && e !== null ? e : {}) as SdkError;
  const message = typeof err.message === "string" ? err.message : "";
  const causeCode = err.cause && typeof err.cause.code === "string" ? err.cause.code : "";
  if (UNREACHABLE_CODES.has(causeCode)) return { ok: false, kind: "unreachable", detail: "Argent's tool-server is not running" };
  if (NO_TARGET.test(message)) return { ok: false, kind: "refused", detail: "no app under automation", noTarget: true };
  if (err.code === "DEVICE_IN_USE") return { ok: false, kind: "refused", detail: "the iPhone is in use by another Argent session" };
  if ((err.issues && err.issues.length > 0) || REFUSED.test(message)) return { ok: false, kind: "refused", detail: "Argent refused the request" };
  return { ok: false, kind: "unknown", detail: err.name === "ArgentToolError" ? "Argent reported an error" : "Argent call failed" };
}

export interface SdkToolsOptions {
  /**
   * Argent session id. The tool-server lets one session at a time claim a device, so
   * an editor agent using Argent cannot drive the phone while a Room does.
   */
  readonly session?: string;
}

/**
 * Tools backed by Argent's SDK. The SDK reads the session from ARGENT_SESSION on each
 * call, so this sets it for the whole process. It is loaded on first use: the SDK is
 * ESM-only and large, and an iPhone shared through SideTap alone never needs it.
 */
export function createSdkArgentTools(options: SdkToolsOptions = {}): ArgentTools {
  const session = options.session ?? "phone-harness";
  if (!/^[\x21-\x7e]{1,128}$/.test(session)) throw new Error("Argent session must be 1 to 128 printable characters without spaces");
  let client: Promise<{ callTool: (name: string, args: Record<string, unknown>, o: { signal: AbortSignal }) => Promise<{ data: unknown; failure?: string }> }> | null = null;
  const load = () => {
    client ??= import("@swmansion/argent/client").then((m) => m.createArgentClient() as never);
    return client;
  };
  return {
    async call(tool, args, timeoutMs) {
      process.env.ARGENT_SESSION = session;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new Error("timeout")), timeoutMs);
      try {
        const c = await load().catch((): null => null);
        if (!c) {
          client = null;
          return { ok: false, kind: "unreachable", detail: "Argent is not installed" };
        }
        const r = await c.callTool(tool, args, { signal: abort.signal });
        if (r.failure !== undefined) return { ok: false, kind: "unknown", detail: "Argent reported a failure" };
        return { ok: true, data: r.data };
      } catch (e) {
        return classifyArgentError(e, abort.signal.aborted);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
