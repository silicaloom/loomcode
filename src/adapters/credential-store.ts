import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";

import { KeyError } from "../core/errors.ts";
import type { CredentialStorePort, GeneratedKeyPair } from "../ports/credential-store.ts";

function invalidPublicKey(message = "Invalid Ed25519 public key PEM"): KeyError {
  return new KeyError(message, {
    code: "KEY_INVALID",
    path: "trust.keys.publicKeyPem",
    nextAction:
      "Re-provision the key pair and pin its valid Ed25519 public key in local trust config.",
  });
}

function invalidPrivateKey(message = "Invalid Ed25519 private key PEM"): KeyError {
  return new KeyError(message, {
    code: "KEY_INVALID",
    path: "credential-store.privateKey",
    nextAction:
      "Re-provision the key pair in the OS credential store or in-process signing broker.",
  });
}

export function publicKeyFingerprint(publicKeyPem: string): string {
  if (
    typeof publicKeyPem !== "string" ||
    !publicKeyPem.includes("-----BEGIN PUBLIC KEY-----") ||
    publicKeyPem.includes("PRIVATE KEY")
  ) {
    throw invalidPublicKey("Public key PEM must contain only an Ed25519 public key");
  }
  try {
    const publicKey = createPublicKey(publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") {
      throw invalidPublicKey("Public key must be an Ed25519 public key");
    }
    const der = publicKey.export({ type: "spki", format: "der" });
    return createHash("sha256").update(der).digest("hex");
  } catch (error) {
    if (error instanceof KeyError) {
      throw error;
    }
    throw invalidPublicKey();
  }
}

function derivePublicKeyPem(privateKeyPem: string): { publicKeyPem: string; fingerprint: string } {
  if (
    typeof privateKeyPem !== "string" ||
    !privateKeyPem.includes("-----BEGIN PRIVATE KEY-----") ||
    privateKeyPem.includes("PUBLIC KEY")
  ) {
    throw invalidPrivateKey("Private key PEM must contain only an Ed25519 private key");
  }
  try {
    const privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw invalidPrivateKey("Private key must be an Ed25519 private key");
    }
    const publicKey = createPublicKey(privateKey);
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    return { publicKeyPem, fingerprint: publicKeyFingerprint(publicKeyPem) };
  } catch (error) {
    if (error instanceof KeyError) {
      throw error;
    }
    throw invalidPrivateKey();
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
