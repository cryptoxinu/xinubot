import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupManifest } from './manifest.ts';
import { isDigest, readSetName } from './set.ts';

/**
 * What lies at the destination, so that a blob is sent once and no manifest is fetched to answer a question. It is a copy
 * of what the manifests say, and of what was found on reading: when it is lost, or speaks of another key, it is made again.
 */
export interface BlobPlace {
  stored: string;
  size: number;
  /** When it was last opened, or written and read back; 0: nobody knows. */
  read: number;
}
export interface IndexedSet {
  purges: string[];
  installId: string;
  /** The purges in spite of which the owner keeps it; null: it is not kept. */
  kept: string[] | null;
  /** Its manifest, database and history were read back as they were written. */
  whole: boolean;
  /** The sealed files that it names and that cannot be opened. */
  bad: string[];
  /** So many files were damaged on the Mac already when it was made. */
  lost: number;
}
interface Content {
  v: 2;
  fingerprint: string;
  blobs: Record<string, [stored: string, size: number, read: number]>;
  sets: Record<string, IndexedSet>;
  bad: string[];
  here: string[];
}

const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0;
const areDigests = (v: unknown): boolean => Array.isArray(v) && v.every(isDigest);
function isContent(v: unknown): v is Content {
  const c = v as Partial<Content> | null;
  if (c?.v !== 2 || typeof c.fingerprint !== 'string') return false;
  if (typeof c.blobs !== 'object' || typeof c.sets !== 'object') return false;
  return (
    areDigests(c.bad) &&
    areDigests(c.here) &&
    Object.entries(c.blobs).every(
      ([plain, at]) =>
        isDigest(plain) && Array.isArray(at) && isDigest(at[0]) && isCount(at[1]) && isCount(at[2]),
    ) &&
    Object.entries(c.sets).every(
      ([name, s]) =>
        readSetName(name) !== null &&
        Array.isArray(s.purges) &&
        typeof s.installId === 'string' &&
        typeof s.whole === 'boolean' &&
        areDigests(s.bad) &&
        isCount(s.lost) &&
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
  /** Sealed files that could not be opened. None of them is trusted again, whatever a manifest says. */
  readonly bad: Set<string>;
  /** Files that are damaged on this Mac, while the copy at the destination is good. */
  readonly here: Set<string>;

  private constructor(path: string, part: string, c: Content) {
    this.#path = path;
    this.#part = part;
    this.fingerprint = c.fingerprint;
    this.blobs = new Map(
      Object.entries(c.blobs).map(([k, [stored, size, read]]) => [k, { stored, size, read }]),
    );
    this.sets = new Map(Object.entries(c.sets));
    this.bad = new Set(c.bad);
    this.here = new Set(c.here);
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
    const none: Content = { v: 2, fingerprint, blobs: {}, sets: {}, bad: [], here: [] };
    return new BackupIndex(join(root, NAME), join(root, 'backup', PART), none);
  }

  /** Takes these sealed files out: the next run sends what they held again. */
  spoiled(stored: Iterable<string>): void {
    for (const s of stored) this.bad.add(s);
    for (const [plain, b] of this.blobs) if (this.bad.has(b.stored)) this.blobs.delete(plain);
  }
  badIn(m: BackupManifest): string[] {
    return m.blobs.filter((b) => this.bad.has(b.stored)).map((b) => b.stored);
  }

  /** The whole file at once, so that a crash leaves the old one or the new one. */
  save(): void {
    const content: Content = {
      ...{ v: 2, fingerprint: this.fingerprint },
      blobs: Object.fromEntries([...this.blobs].map(([k, b]) => [k, [b.stored, b.size, b.read]])),
      sets: Object.fromEntries(this.sets),
      ...{ bad: [...this.bad], here: [...this.here] },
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
