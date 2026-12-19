export interface NonceConsumptionRecord {
  proofId: string;
  purpose: string;
  expiresAt: string;
}

export interface NonceStorePort {
  consume(nonce: string, record: NonceConsumptionRecord): Promise<boolean>;
}
