export type FsEntryKind = "file" | "directory" | "symlink" | "other" | "missing";

export interface FsPort {
  exists(path: string): Promise<boolean>;
  entryKind(path: string): Promise<FsEntryKind>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
}
