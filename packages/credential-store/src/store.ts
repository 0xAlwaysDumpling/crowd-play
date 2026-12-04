/**
 * Local credential store (Requirements 4.10, 4.11, 10.2).
 * Secrets live in one file under the Host's data directory: directory 0700, file 0600.
 * An optional cipher (Electron safeStorage in the Desktop_App) encrypts the file.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CredentialEntry, CredentialKind } from "./models.js";

export interface SecretCipher {
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

/** No encryption; relies on file permissions. Used when no OS keychain is available. */
export const plainCipher: SecretCipher = {
  encrypt: (s) => Buffer.from(s, "utf8"),
  decrypt: (b) => b.toString("utf8"),
};

interface StoredSecret {
  readonly kind: CredentialKind;
  readonly providerId: string;
  readonly value: string;
}

const FILE = "credentials.bin";
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function secretRef(kind: CredentialKind, providerId: string): string {
  return `${kind}/${providerId}`;
}

export class CredentialStore {
  private cache: Map<string, StoredSecret> | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly cipher: SecretCipher = plainCipher,
  ) {}

  async set(kind: CredentialKind, providerId: string, value: string): Promise<CredentialEntry> {
    if (!ID.test(providerId)) throw new Error("providerId must be lowercase letters, digits, and dashes");
    if (!value) throw new Error("secret must not be empty");
    const all = await this.load();
    const ref = secretRef(kind, providerId);
    all.set(ref, { kind, providerId, value });
    await this.save(all);
    return { kind, providerId, secretRef: ref };
  }

  async get(kind: CredentialKind, providerId: string): Promise<string | null> {
    return (await this.load()).get(secretRef(kind, providerId))?.value ?? null;
  }

  async delete(kind: CredentialKind, providerId: string): Promise<void> {
    const all = await this.load();
    if (all.delete(secretRef(kind, providerId))) await this.save(all);
  }

  /** Metadata only. Never includes secret values. */
  async list(): Promise<CredentialEntry[]> {
    return [...(await this.load()).entries()].map(([ref, s]) => ({ kind: s.kind, providerId: s.providerId, secretRef: ref }));
  }

  /** Every stored secret value, for the Redactor. */
  async secretValues(): Promise<string[]> {
    return [...(await this.load()).values()].map((s) => s.value);
  }

  private async load(): Promise<Map<string, StoredSecret>> {
    if (this.cache) return this.cache;
    let data: Buffer;
    try {
      data = await readFile(join(this.dataDir, FILE));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return (this.cache = new Map());
      throw e;
    }
    const parsed = JSON.parse(this.cipher.decrypt(data)) as StoredSecret[];
    this.cache = new Map(parsed.map((s) => [secretRef(s.kind, s.providerId), s]));
    return this.cache;
  }

  private async save(all: Map<string, StoredSecret>): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await chmod(this.dataDir, 0o700);
    const tmp = join(this.dataDir, `${FILE}.tmp`);
    await writeFile(tmp, this.cipher.encrypt(JSON.stringify([...all.values()])), { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, join(this.dataDir, FILE));
    this.cache = all;
  }
}
