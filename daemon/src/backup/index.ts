import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDigest, readSetName } from './set.ts';

/**
 * What lies at the destination, so that a blob is sent once and no manifest is fetched to answer a question. It is a copy
 * of what the manifests say: when it is lost, or speaks of another key, it is made again from them.
 */
export interface BlobPlace {
  stored: string;
  size: number;
}
export interface IndexedSet {
  ledgerN: number;
  installId: string;
  /** The purges in spite of which the owner keeps it; null: it is not kept. */
  kept: string[] | null;
  /** It was read back whole. */
  good: boolean;
}
interface Content {
  v: 1;
  fingerprint: string;
  blobs: Record<string, [stored: string, size: number]>;
  sets: Record<string, IndexedSet>;
}

const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0;
function isContent(v: unknown): v is Content {
  const c = v as Partial<Content> | null;
  if (c?.v !== 1 || typeof c.fingerprint !== 'string') return false;
  if (typeof c.blobs !== 'object' || typeof c.sets !== 'object') return false;
  return (
    Object.entries(c.blobs).every(
      ([plain, at]) => isDigest(plain) && Array.isArray(at) && isDigest(at[0]) && isCount(at[1]),
    ) &&
    Object.entries(c.sets).every(
      ([name, s]) =>
        readSetName(name) !== null &&
        isCount(s.ledgerN) &&
        typeof s.installId === 'string' &&
        typeof s.good === 'boolean' &&
        (s.kept === null || Array.isArray(s.kept)),
    )
  );
}

export class BackupIndex {
  readonly #path: string;
  readonly #part: string;
  fingerprint: string;
  readonly blobs: Map<string, BlobPlace>;
  readonly sets: Map<string, IndexedSet>;

  private constructor(path: string, part: string, c: Content) {
    this.#path = path;
    this.#part = part;
    this.fingerprint = c.fingerprint;
    this.blobs = new Map(Object.entries(c.blobs).map(([k, [stored, size]]) => [k, { stored, size }]));
    this.sets = new Map(Object.entries(c.sets));
  }

  /** Null when there is none that can be read for this key. */
  static read(root: string, fingerprint: string): BackupIndex | null {
    let v: unknown;
    try {
      v = JSON.parse(readFileSync(join(root, NAME), 'utf8'));
    } catch {
      return null;
    }
    if (!isContent(v) || v.fingerprint !== fingerprint) return null;
    return new BackupIndex(join(root, NAME), join(root, 'backup', PART), v);
  }
  static empty(root: string, fingerprint: string): BackupIndex {
    const none: Content = { v: 1, fingerprint, blobs: {}, sets: {} };
    return new BackupIndex(join(root, NAME), join(root, 'backup', PART), none);
  }

  /** The whole file at once, so that a crash leaves the old one or the new one. */
  save(): void {
    const content: Content = {
      ...{ v: 1, fingerprint: this.fingerprint },
      blobs: Object.fromEntries([...this.blobs].map(([k, b]) => [k, [b.stored, b.size]])),
      sets: Object.fromEntries(this.sets),
    };
    rmSync(this.#part, { force: true });
    const file = openSync(this.#part, 'wx', 0o600);
    try {
      writeFileSync(file, JSON.stringify(content));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(this.#part, this.#path);
  }
}
const NAME = 'backup-index.json';
const PART = 'index.part';
