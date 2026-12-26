import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackupManifest } from './manifest.ts';
import { isDigest, isStoredName, readSetName } from './set.ts';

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
type Stored = Pick<BlobPlace, 'stored' | 'size'>;
export interface IndexedSet {
  purges: string[];
  installId: string;
  /** The purges in spite of which the owner keeps it; null: it is not kept. */
  kept: string[] | null;
  /** Its manifest, database and history were read back as they were written. */
  whole: boolean;
  /** The sealed files that it names and that cannot be opened. */
  bad: string[];
  /** Files that were damaged on the Mac already when it was made, by their names in `blobs/`. */
  lost: string[];
}
interface Content {
  v: 5;
  fingerprint: string;
  blobs: Record<string, [stored: string, size: number, read: number]>;
  sets: Record<string, IndexedSet>;
  bad: string[];
  gone: Record<string, number>;
  here: Record<string, number>;
  doubt: Record<string, number>;
  loose: string[];
}

const isCount = (v: unknown): boolean => Number.isSafeInteger(v) && Number(v) >= 0;
const areDigests = (v: unknown): boolean => Array.isArray(v) && v.every(isDigest);
function isContent(v: unknown): v is Content {
  const c = v as Partial<Content> | null;
  if (c?.v !== 5 || typeof c.fingerprint !== 'string') return false;
  if ([c.blobs, c.sets, c.gone, c.here, c.doubt].some((part) => typeof part !== 'object' || part === null))
    return false;
  return (
    areDigests(c.bad) &&
    areDigests(c.loose) &&
    [c.gone, c.here].every((part) =>
      Object.entries(part ?? {}).every(([name, n]) => isDigest(name) && isCount(n)),
    ) &&
    Object.entries(c.doubt ?? {}).every(([name, at]) => isStoredName(name) && isCount(at)) &&
    Object.entries(c.blobs ?? {}).every(
      ([plain, at]) =>
        isDigest(plain) && Array.isArray(at) && isDigest(at[0]) && isCount(at[1]) && isCount(at[2]),
    ) &&
    Object.entries(c.sets ?? {}).every(
      ([name, s]) =>
        readSetName(name) !== null &&
        Array.isArray(s.purges) &&
        typeof s.installId === 'string' &&
        typeof s.whole === 'boolean' &&
        areDigests(s.bad) &&
        areDigests(s.lost) &&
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
  /** Sealed files that do not lie there now, with their sizes. On another disk, or on the old one again, they may. */
  readonly gone: Map<string, number>;
  /**
   * Files that are damaged on this Mac, while the copy at the destination is good, each with how often it could not be
   * put back.
   */
  readonly here: Map<string, number>;
  /** Files that the disk refuses to read while it gives others, by name, each with when that began. */
  readonly #doubt: Map<string, number>;
  /** Sealed files that were sent, and that perhaps no manifest names: the next clearing looks. */
  readonly loose: Set<string>;

  private constructor(path: string, part: string, c: Content) {
    this.#path = path;
    this.#part = part;
    this.fingerprint = c.fingerprint;
    this.blobs = new Map(
      Object.entries(c.blobs).map(([k, [stored, size, read]]) => [k, { stored, size, read }]),
    );
    this.sets = new Map(Object.entries(c.sets));
    this.bad = new Set(c.bad);
    this.gone = new Map(Object.entries(c.gone));
    this.here = new Map(Object.entries(c.here));
    this.#doubt = new Map(Object.entries(c.doubt));
    this.loose = new Set(c.loose);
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
    const none: Content = {
      ...{ v: 5, fingerprint, blobs: {}, sets: {} },
      ...{ bad: [], gone: {}, here: {}, doubt: {}, loose: [] },
    };
    return new BackupIndex(join(root, NAME), join(root, 'backup', PART), none);
  }

  /** A set as its manifest says it: what that names is not loose. */
  named(name: string, set: IndexedSet, blobs: BackupManifest['blobs']): void {
    this.sets.set(name, set);
    for (const b of blobs) this.loose.delete(b.stored);
  }
  /** This set is not there any more, and which files it alone named is not known here. */
  dropped(name: string): void {
    this.sets.delete(name);
    for (const b of this.blobs.values()) this.loose.add(b.stored);
  }

  /** Takes these sealed files out: the next run sends what they held again. */
  spoiled(stored: Iterable<string>): void {
    for (const s of stored) this.bad.add(s);
    this.#dropBad();
  }
  /** Compares these with what lies there. A set whose file is there again is forgotten, so that it is read anew. */
  missing(files: readonly Stored[], isThere: (f: Stored) => boolean): void {
    for (const [stored, size] of this.gone) {
      if (!isThere({ stored, size })) continue;
      this.gone.delete(stored);
      for (const [name, s] of this.sets) if (s.bad.includes(stored)) this.sets.delete(name);
    }
    for (const f of files) if (!isThere(f)) this.gone.set(f.stored, f.size);
    this.#dropBad();
  }
  #dropBad(): void {
    for (const [plain, b] of this.blobs) if (this.isBad(b.stored)) this.blobs.delete(plain);
  }
  /** The disk would not read this file. True: that has gone on for so long that it counts as damaged, until it is read. */
  refused(name: string, now: number): boolean {
    const since = Math.min(this.#doubt.get(name) ?? now, now);
    this.#doubt.set(name, since);
    return now - since >= DOUBT_MS;
  }
  /** It was read. */
  gave(name: string): void {
    this.#doubt.delete(name);
  }
  /** Of all others nobody asks any more. */
  doubtOnly(names: ReadonlySet<string>): void {
    for (const name of this.#doubt.keys()) if (!names.has(name)) this.#doubt.delete(name);
  }
  /** Whether a set that names it lacks it. */
  isBad(stored: string): boolean {
    return this.bad.has(stored) || this.gone.has(stored);
  }
  badIn(m: BackupManifest): string[] {
    return m.blobs.filter((b) => this.isBad(b.stored)).map((b) => b.stored);
  }

  /** The whole file at once, so that a crash leaves the old one or the new one. */
  save(): void {
    const content: Content = {
      ...{ v: 5, fingerprint: this.fingerprint },
      blobs: Object.fromEntries([...this.blobs].map(([k, b]) => [k, [b.stored, b.size, b.read]])),
      sets: Object.fromEntries(this.sets),
      ...{ bad: [...this.bad], gone: Object.fromEntries(this.gone) },
      ...{ here: Object.fromEntries(this.here), doubt: Object.fromEntries(this.#doubt) },
      loose: [...this.loose],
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
/** Shorter than a week, so that the second weekly test that meets it sees the end of it. */
const DOUBT_MS = 6 * 24 * 60 * 60 * 1000;
const NAME = 'backup-index.json';
const PART = 'index.part';
