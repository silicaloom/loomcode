export interface FsPort {
  exists(target: string): Promise<boolean>;
  readText(target: string): Promise<string>;
  writeText(target: string, content: string): Promise<void>;
  ensureDir(target: string): Promise<void>;
}
