export interface LockOwner {
  pid: number;
  host: string;
}

export interface LockRecord {
  runId: string;
  taskId: string;
  owner: LockOwner;
  heartbeatAt: string;
  fencingToken: number;
}

export interface LockLease {
  record: LockRecord;
  token: number;
}

export interface LockInspection {
  lock: LockRecord | null;
  stale: boolean;
}

export interface GuardPort {
  withGuard<T>(operation: () => Promise<T> | T): Promise<T>;
}

export interface AcquireTaskInput {
  owner: LockOwner;
  taskId: string;
  runId?: string;
}

export interface LockPort {
  acquire(input: AcquireTaskInput): Promise<LockLease>;
  renew(token: number): Promise<LockLease>;
  release(token: number): Promise<boolean>;
  assertFencing(token: number): Promise<LockRecord>;
  runFenced<T>(token: number, operation: () => Promise<T> | T): Promise<T>;
  inspect(): Promise<LockInspection>;
  recoverStale(): Promise<LockRecord | null>;
}
