import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";

import { KeyError } from "../core/errors.ts";
import type { CredentialStorePort, GeneratedKeyPair } from "../ports/credential-store.ts";

export function publicKeyFingerprint(publicKeyPem: string): string {
  try {
    const publicKey = createPublicKey(publicKeyPem);
    const der = publicKey.export({ type: "spki", format: "der" });
    return createHash("sha256").update(der).digest("hex");
  } catch {
    throw new KeyError("Invalid Ed25519 public key PEM", {
      code: "KEY_INVALID",
      path: "trust.keys.publicKeyPem",
      nextAction:
        "Re-provision the key pair and pin its valid Ed25519 public key in local trust config.",
    });
  }
}

function derivePublicKeyPem(privateKeyPem: string): { publicKeyPem: string; fingerprint: string } {
  try {
    const privateKey = createPrivateKey(privateKeyPem);
    const publicKey = createPublicKey(privateKey);
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    return { publicKeyPem, fingerprint: publicKeyFingerprint(publicKeyPem) };
  } catch {
    throw new KeyError("Invalid Ed25519 private key PEM", {
      code: "KEY_INVALID",
      path: "credential-store.privateKey",
      nextAction:
        "Re-provision the key pair in the OS credential store or in-process signing broker.",
    });
  }
}

export class InMemoryCredentialStore implements CredentialStorePort {
  readonly #privateKeys = new Map<string, string>();

  async generateKeyPair(reference: string): Promise<GeneratedKeyPair> {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    this.#privateKeys.set(reference, privateKey);
    return {
      publicKeyPem: publicKey,
      fingerprint: publicKeyFingerprint(publicKey),
    };
  }

  async importPrivateKey(reference: string, privateKeyPem: string): Promise<GeneratedKeyPair> {
    const derived = derivePublicKeyPem(privateKeyPem);
    this.#privateKeys.set(reference, privateKeyPem);
    return derived;
  }

  async loadPrivateKey(reference: string): Promise<string | null> {
    return this.#privateKeys.get(reference) ?? null;
  }

  async deleteKey(reference: string): Promise<void> {
    this.#privateKeys.delete(reference);
  }

  async hasKey(reference: string): Promise<boolean> {
    return this.#privateKeys.has(reference);
  }
}
