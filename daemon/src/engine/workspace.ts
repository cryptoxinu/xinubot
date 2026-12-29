import {
  type BigIntStats,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Labels, Origin } from '@xinu/proto';
import { XinuError, diskError } from '../errors.ts';
import { unlock } from '../store/datadir.ts';
import { knownFile } from '../store/file-records.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { sha256 } from '../tools/files/hash.ts';
import { plainName } from '../tools/paths/sensitive.ts';
import { isOfMac, isOfWork } from './downloads.ts';

export { unlock };

/** What is known of one file in a workspace. `relPath` begins with `files/` or `tmp/`. */
export type FileRecord = {
  relPath: string;
  sha256: string;
  origin: Origin;
  labels: Labels;
  /** Digest of the mark copied from an owner's folder, valid only at this path for these bytes. */
  copiedMark?: string;
};

/** Where a file comes from that code puts into a workspace. A stored one is what this conversation knows it as. */
export type PlacedFrom =
  | { blob: string; threadId: string }
  /**
   * A download. `labels`: what is known of where it came from. It is untrusted, whatever they say. One from a bot's own Mac is
   * refused without the space, the private mark and the source that came with it, and one from a project in there without the
   * labels of that project.
   */
  | { quarantine: string; labels?: Labels };

export interface Workspace {
  /** Makes the workspace of a run unless it is there, and gives its real path. */
  open(runId: string): Promise<string>;
  /** Puts a file under `files/in/`, by code only, and gives its path from the root of the workspace. */
  place(runId: string, from: PlacedFrom, name: string): Promise<string>;
  /** Like `place`, once in a run for each name, which `safeName` has made: one that has gone from there since does not come back. */
  placeOnce(runId: string, from: PlacedFrom, name: string): Promise<void>;
  /** Puts bytes of ours at this path, with what is known of them, and follows no link that a job has left there. */
  write(runId: string, data: Uint8Array, record: Omit<FileRecord, 'sha256'>): Promise<void>;
  /** What is known of the file as it is now. One whose bytes nobody recorded has both flags. */
  labelsOf(runId: string, relPath: string): FileRecord;
  /** Before the bytes stand under their name, so that a kill in between leaves nothing without its labels. */
  note(runId: string, ...records: FileRecord[]): void;
  /** Every plain file, for `changedSince`. */
  look(runId: string): Look;
  /** Notes each file that a job made or changed since `before`, and answers their paths. */
  noteChanged(runId: string, before: Look, as: Pick<FileRecord, 'origin' | 'labels'>): Promise<string[]>;
  /** What all of its files together bring into a thread, by their names and without a look at their bytes. */
  labelsIn(runId: string): Labels;
  /** The files that came from outside, whatever became of their labels. */
  untrusted(runId: string): string[];
  /** Remembers which files of the owner a run took a copy of, before the copies stand there. */
  take(runId: string, files: readonly TakenFile[]): void;
  /** Deletes the workspaces of runs that `keep` no longer names. */
  sweep(keep: (runId: string) => boolean): Promise<void>;
  /** Deletes one. It does nothing when it is gone. */
  remove(runId: string): Promise<void>;
  /**
   * Closes one while something of a job may live: it goes to a name at which the sandbox of that job lets nothing be
   * written. Nobody can work in it until `releaseAll` brings it back.
   */
  hold(runId: string): void;
  releaseAll(): void;
}
/** The state of each file, by its path. Its change time cannot be set back by a job. */
export type Look = ReadonlyMap<string, string>;

/** A file of the owner that a run has a copy of: where it was, and its bytes. */
export type TakenFile = { path: string; sha256: string };
/** Sees to a copy whose first one may be gone, before the workspace is deleted. It throws when the copy has to stay. */
export type Rescue = (runId: string, copies: readonly { real: string; from: string }[]) => Promise<void>;

const RUN_ID = /^run_[0-9A-Z]{26}$/;
const AREAS = ['files', 'tmp'] as const;
const IN = join('files', 'in');
const HELD = '.held';
const RECORD = 'labels.json';
/** The names under which `placeOnce` has put something into this workspace. */
const PLACED = 'placed.json';
/** The files of the owner that the run took a copy of. */
const TAKEN = 'taken.json';
/** In bytes, as the disk counts them. It leaves room for a number and for the name of a file that is half written. */
const MAX_STEM = 120;
const MAX_END = 20;
/** A file of which nobody has said anything. */
const UNKNOWN: Pick<FileRecord, 'origin' | 'labels'> = {
  origin: 'untrusted',
  labels: { spaces: [], private: true, untrusted: true, privateSources: ['unknown-file'] },
};

export class RunWorkspaces implements Workspace {
  readonly #folder: string;
  readonly #quarantine: string;
  readonly #blobs: () => BlobStore;
  readonly #store: () => Store;
  readonly #rescue: Rescue;
  /** The digest of each file that `untrusted` has read, by run and path, for as long as its state stays the same. */
  readonly #read = new Map<string, Map<string, { state: string; digest: string }>>();

  constructor(o: { dataRoot: string; blobs: () => BlobStore; store: () => Store; rescue?: Rescue }) {
    this.#folder = join(o.dataRoot, 'workspaces');
    this.#quarantine = join(o.dataRoot, 'quarantine');
    this.#blobs = o.blobs;
    this.#store = o.store;
    this.#rescue = o.rescue ?? (() => Promise.resolve());
  }

  #root(runId: string): string {
    if (!RUN_ID.test(runId)) throw new XinuError('invalid_argument', 'this is no run');
    const root = join(this.#folder, runId);
    if (existsSync(`${root}${HELD}`))
      throw new XinuError(
        'conflict',
        'something that a command started could not be ended, so the files of this conversation are closed until it is gone',
      );
    return root;
  }

  hold(runId: string): void {
    const root = join(this.#folder, runId);
    if (RUN_ID.test(runId) && existsSync(root)) renameSync(root, `${root}${HELD}`);
  }
  releaseAll(): void {
    if (!existsSync(this.#folder)) return;
    for (const name of readdirSync(this.#folder)) {
      const runId = name.slice(0, -HELD.length);
      if (name.endsWith(HELD) && RUN_ID.test(runId))
        renameSync(join(this.#folder, name), join(this.#folder, runId));
    }
  }

  open(runId: string): Promise<string> {
    const root = this.#root(runId);
    for (const path of [root, ...AREAS.map((a) => join(root, a)), join(root, 'jobs')]) realFolder(path);
    // The data folder may stand behind a link, and the sandbox judges real paths only.
    return Promise.resolve(realpathSync.native(root));
  }

  async place(runId: string, from: PlacedFrom, name: string): Promise<string> {
    const { data, ...as } = await this.#take(from);
    const relPath = join(IN, freeName(await this.#in(runId), safeName(name)));
    // Two of one name may come here at once. Between the free name and the file nothing else gets a turn.
    this.#write(runId, data, { relPath, ...as });
    return relPath;
  }

  async placeOnce(runId: string, from: PlacedFrom, name: string): Promise<void> {
    if (this.#placed(runId).includes(name)) return;
    const { data, ...as } = await this.#take(from);
    const folder = await this.#in(runId);
    // Several calls of a run come here at once. From this look to the note of the name nothing else gets a turn.
    const placed = this.#placed(runId);
    if (placed.includes(name)) return;
    // After a kill between the two it stands there already.
    if (!existsSync(join(folder, name))) this.#write(runId, data, { relPath: join(IN, name), ...as });
    writeWhole(join(this.#root(runId), PLACED), Buffer.from(JSON.stringify([...placed, name])));
  }

  #placed(runId: string): string[] {
    const path = join(this.#root(runId), PLACED);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as string[]) : [];
  }

  async #in(runId: string): Promise<string> {
    const folder = join(await this.open(runId), IN);
    realFolder(folder);
    return folder;
  }

  async write(runId: string, data: Uint8Array, record: Omit<FileRecord, 'sha256'>): Promise<void> {
    await this.open(runId);
    this.#write(runId, data, record);
  }

  /** The folder must be a real one. A link under the name of the file itself is replaced and not followed. */
  #write(runId: string, data: Uint8Array, record: Omit<FileRecord, 'sha256'>): void {
    this.note(runId, { ...record, sha256: sha256(data) });
    writeWhole(join(this.#root(runId), record.relPath), data);
  }

  async #take(from: PlacedFrom): Promise<{ data: Uint8Array } & Pick<FileRecord, 'origin' | 'labels'>> {
    if ('quarantine' in from) {
      if (basename(from.quarantine) !== from.quarantine || from.quarantine.startsWith('.'))
        throw new XinuError('invalid_argument', 'this names no download');
      // Whatever the network brought is untrusted. Nothing private is known of it before somebody says so.
      const known = from.labels ?? { spaces: [], private: false, privateSources: [] };
      const isKnown = known.private && known.spaces.length > 0 && known.privateSources.length > 0;
      const isUnsaid = isOfWork(from.quarantine) && from.labels === undefined;
      if (isUnsaid || (isOfMac(from.quarantine) && !isKnown))
        throw new XinuError('invalid_argument', "a file of the bot's Mac goes nowhere without its labels");
      const labels = { ...known, untrusted: true };
      return { data: await readFile(join(this.#quarantine, from.quarantine)), origin: 'untrusted', labels };
    }
    const known = this.#store().readTx((r) => knownFile(r, from.blob, from.threadId));
    if (known === null) throw new XinuError('not_found', 'no such file');
    const data = await Array.fromAsync(this.#blobs().open(from.blob));
    return { data: Buffer.concat(data), ...known };
  }

  labelsOf(runId: string, relPath: string): FileRecord {
    const digest = sha256(readFileSync(join(this.#root(runId), relPath)));
    const found = byBytes(this.#records(runId)).get(keyOf({ relPath, sha256: digest }));
    return found ?? { relPath, sha256: digest, ...UNKNOWN };
  }

  #records(runId: string): FileRecord[] {
    try {
      return JSON.parse(readFileSync(join(this.#root(runId), RECORD), 'utf8')) as FileRecord[];
    } catch {
      // Without a record every file is an unknown one, which is the strictest answer.
      return [];
    }
  }

  note(runId: string, ...records: FileRecord[]): void {
    this.#noteAll(runId, records);
  }

  /** The record of the bytes that stand there now is kept beside the new one, for whoever is killed before the change. */
  #noteAll(runId: string, records: readonly FileRecord[]): void {
    if (records.length === 0) return;
    const root = this.#root(runId);
    const paths = new Set(records.map((r) => r.relPath));
    const newer = byBytes(records);
    const kept = this.#records(runId).filter((old) => {
      if (!existsSync(join(root, old.relPath))) return false;
      if (!paths.has(old.relPath)) return true;
      const now = sha256(readFileSync(join(root, old.relPath)));
      return old.sha256 === now && !newer.has(keyOf(old));
    });
    writeWhole(join(root, RECORD), Buffer.from(JSON.stringify([...kept, ...records])));
  }

  look(runId: string): Look {
    const root = this.#root(runId);
    const found = new Map<string, string>();
    for (const relPath of plainFiles(root)) {
      const s = lstatSync(join(root, relPath), { bigint: true, throwIfNoEntry: false });
      if (s !== undefined) found.set(relPath, stateOf(s));
    }
    return found;
  }

  async noteChanged(
    runId: string,
    before: Look,
    as: Pick<FileRecord, 'origin' | 'labels'>,
  ): Promise<string[]> {
    const root = this.#root(runId);
    const changed = [...this.look(runId)].filter(([path, state]) => before.get(path) !== state);
    const records: FileRecord[] = [];
    for (const [relPath] of changed) {
      try {
        records.push({ relPath, sha256: sha256(await readFile(join(root, relPath))), ...as });
      } catch {
        // It cannot be read, by a tool neither. Without a record it is an unknown file.
      }
    }
    this.#noteAll(runId, records);
    return changed.map(([path]) => path);
  }

  labelsIn(runId: string): Labels {
    const known = new Map(this.#records(runId).map((r) => [r.relPath, r.labels]));
    return plainFiles(this.#root(runId))
      .map((path) => known.get(path) ?? UNKNOWN.labels)
      .reduce(unionLabels, { spaces: [], private: false, untrusted: false, privateSources: [] });
  }

  untrusted(runId: string): string[] {
    const root = this.#root(runId);
    const known = byBytes(this.#records(runId));
    const before = this.#read.get(runId);
    const now = new Map<string, { state: string; digest: string }>();
    this.#read.set(runId, now);
    return plainFiles(root).filter((relPath) => {
      try {
        const path = join(root, relPath);
        // The state is taken first: a change in between shows itself at the next look.
        const state = stateOf(lstatSync(path, { bigint: true }));
        const old = before?.get(relPath);
        const digest = old?.state === state ? old.digest : sha256(readFileSync(path));
        now.set(relPath, { state, digest });
        return (known.get(keyOf({ relPath, sha256: digest })) ?? UNKNOWN).origin === 'untrusted';
      } catch {
        return true;
      }
    });
  }

  async sweep(keep: (runId: string) => boolean): Promise<void> {
    for (const name of readdirSync(this.#folder))
      // One that cannot go now must not keep the others.
      if (RUN_ID.test(name) && !keep(name)) await this.remove(name).catch(() => undefined);
  }

  async remove(runId: string): Promise<void> {
    this.#read.delete(runId);
    // One that is closed goes with a later sweep.
    if (existsSync(join(this.#folder, `${runId}${HELD}`))) return;
    const root = this.#root(runId);
    if (!existsSync(root)) return;
    unlock(root);
    // What is rescued is opened by its real path, and the data folder may stand behind a link (see `open`). A link in the
    // place of the workspace itself is not followed.
    const copies = this.#copies(runId, join(realpathSync.native(this.#folder), runId));
    if (copies.length > 0) await this.#rescue(runId, copies);
    rmSync(root, { recursive: true, force: true });
  }

  take(runId: string, files: readonly TakenFile[]): void {
    const all = new Map([...this.#taken(runId), ...files].map((f) => [`${f.sha256} ${f.path}`, f]));
    writeWhole(join(this.#root(runId), TAKEN), Buffer.from(JSON.stringify([...all.values()])));
  }
  #taken(runId: string): TakenFile[] {
    const path = join(this.#root(runId), TAKEN);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as TakenFile[]) : [];
  }
  /** The files here that still are what the owner had, whatever they are called now, each with where it came from. */
  #copies(runId: string, root: string): { real: string; from: string }[] {
    const taken = this.#taken(runId);
    if (taken.length === 0) return [];
    const at = new Map(plainFiles(root).map((p) => [sha256(readFileSync(join(root, p))), join(root, p)]));
    return taken.flatMap(({ path, sha256: digest }) => {
      const real = at.get(digest);
      return real === undefined ? [] : [{ real, from: path }];
    });
  }
}

const stateOf = (s: BigIntStats): string => [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(' ');

/** The plain files of both areas. A link is none, and what it leads to is found where it stands. */
function plainFiles(root: string): string[] {
  const inside = (relPath: string): string[] => {
    try {
      return readdirSync(join(root, relPath), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? inside(join(relPath, e.name)) : e.isFile() ? [join(relPath, e.name)] : [],
      );
    } catch {
      return [];
    }
  };
  // A job can put a link in the place of an area as well.
  return AREAS.filter((a) => isFolder(join(root, a))).flatMap(inside);
}

const keyOf = (r: Pick<FileRecord, 'relPath' | 'sha256'>): string => `${r.sha256} ${r.relPath}`;
/** Of two records of the same bytes at the same place the first one counts. */
const byBytes = (records: readonly FileRecord[]): Map<string, FileRecord> =>
  new Map(records.toReversed().map((r) => [keyOf(r), r]));

const isFolder = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * Makes the folder unless it is there. A job may have put a link to anywhere in its place, and what we write would go
 * along it, outside of every sandbox; so whatever is no folder is moved aside.
 */
function realFolder(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined && !isFolder(path))
    renameSync(path, join(dirname(path), freeName(dirname(path), `${basename(path)}-old`)));
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** The old file or the new one, whenever the process is killed. For files of ours alone. */
function writeWhole(path: string, data: Uint8Array): void {
  const temporary = `${path}.new`;
  try {
    rmSync(temporary, { force: true });
    const file = openSync(temporary, 'wx', 0o600);
    try {
      for (let at = 0; at < data.byteLength;) at += writeSync(file, data, at);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
    const folder = openSync(dirname(path), 'r');
    fsyncSync(folder);
    closeSync(folder);
  } catch (e) {
    rmSync(temporary, { force: true });
    throw diskError(e);
  }
}

/** The beginning of a text that has at most so many bytes, without a half of a letter at its end. */
function firstBytes(text: string, most: number): string {
  let left = most;
  let end = 0;
  for (const letter of text) {
    left -= Buffer.byteLength(letter);
    if (left < 0) break;
    end += letter.length;
  }
  return text.slice(0, end);
}

/**
 * One plain name out of what a sender called the file. `mark` stands before the ending, however long the name is.
 */
export function safeName(given: string, mark = ''): string {
  const plain = basename(given.normalize('NFC').replaceAll('\\', '/'))
    // eslint-disable-next-line no-control-regex
    .replaceAll(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^[.\s-]+/, '');
  const stem = plain.slice(0, plain.length - extname(plain).length);
  const room = MAX_STEM - Buffer.byteLength(mark);
  return plainName(`${firstBytes(stem, room) || 'file'}${mark}${firstBytes(extname(plain), MAX_END)}`);
}

function freeName(folder: string, name: string): string {
  const end = extname(name);
  const stem = name.slice(0, name.length - end.length);
  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${stem}-${n}${end}`;
    if (lstatSync(join(folder, free), { throwIfNoEntry: false }) === undefined) return free;
  }
}
