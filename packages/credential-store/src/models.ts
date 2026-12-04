/** Credential metadata (design: Data Models). Secret values never live in this type. */
export type CredentialKind = "ai-provider" | "ai-subscription" | "sharing-provider";

export interface CredentialEntry {
  readonly kind: CredentialKind;
  /** e.g. "tailscale-funnel", "ngrok", or an AI provider name. */
  readonly providerId: string;
  /** Opaque reference to the secret in the local store. */
  readonly secretRef: string;
}
