export interface GeneratedKeyPair {
  publicKeyPem: string;
  fingerprint: string;
}

export interface CredentialStorePort {
  generateKeyPair(reference: string): Promise<GeneratedKeyPair>;
  importPrivateKey(reference: string, privateKeyPem: string): Promise<GeneratedKeyPair>;
  loadPrivateKey(reference: string): Promise<string | null>;
  deleteKey(reference: string): Promise<void>;
  hasKey(reference: string): Promise<boolean>;
}
