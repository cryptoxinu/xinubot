import {
  type BigIntStats,
  chmodSync,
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
import type { BlobStore, Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { sha256 } from '../tools/files/hash.ts';
import { plainName } from '../tools/paths/sensitive.ts';

/** What is known of one file in a workspace. `relPath` begins with `files/` or `tmp/`. */
export type FileRecord = { relPath: string; sha256: string; origin: Origin; labels: Labels };

/** Where a file comes from that code puts into a workspace. */
export type PlacedFrom = { blob: string } | { quarantine: string };

export interface Workspace {
  /** Makes the workspace of a run unless it is there, and gives its real path. */
  open(runId: string): Promise<string>;
  /** Puts a file under `files/in/`, by code only, and gives its path from the root of the workspace. */
  place(runId: string, from: PlacedFrom, name: string): Promise<string>;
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
  /** Deletes the workspaces of runs that `keep` no longer names. */
  sweep(keep: (runId: string) => boolean): Promise<void>;
  /** Deletes one. It does nothing when it is gone. */
  remove(runId: string): Promise<void>;
}
/** The state of each file, by its path. Its change time cannot be set back by a job. */
export type Look = ReadonlyMap<string, string>;

const RUN_ID = /^run_[0-9A-Z]{26}$/;
const AREAS = ['files', 'tmp'] as const;
const RECORD = 'labels.json';
const MAX_NAME = 120;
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

  constructor(o: { dataRoot: string; blobs: () => BlobStore; store: () => Store }) {
    this.#folder = join(o.dataRoot, 'workspaces');
    this.#quarantine = join(o.dataRoot, 'quarantine');
    this.#blobs = o.blobs;
    this.#store = o.store;
  }

  #root(runId: string): string {
    if (!RUN_ID.test(runId)) throw new XinuError('invalid_argument', 'this is no run');
    return join(this.#folder, runId);
  }

  open(runId: string): Promise<string> {
    const root = this.#root(runId);
    for (const path of [root, ...AREAS.map((a) => join(root, a)), join(root, 'jobs')])
      mkdirSync(path, { recursive: true, mode: 0o700 });
    // The data folder may stand behind a link, and the sandbox judges real paths only.
    return Promise.resolve(realpathSync.native(root));
  }

  async place(runId: string, from: PlacedFrom, name: string): Promise<string> {
    const root = await this.open(runId);
    const { data, origin, labels } = await this.#take(from);
    const folder = join(root, 'files', 'in');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const relPath = join('files', 'in', freeName(folder, safeName(name)));
    this.note(runId, { relPath, sha256: sha256(data), origin, labels });
    writeWhole(join(root, relPath), data);
    return relPath;
  }

  async #take(from: PlacedFrom): Promise<{ data: Uint8Array } & Pick<FileRecord, 'origin' | 'labels'>> {
    if ('quarantine' in from) {
      if (basename(from.quarantine) !== from.quarantine || from.quarantine.startsWith('.'))
        throw new XinuError('invalid_argument', 'this names no download');
      // Whatever the network brought is untrusted. Nothing private is known of it before somebody says so.
      const labels = { spaces: [], private: false, untrusted: true, privateSources: [] };
      return { data: await readFile(join(this.#quarantine, from.quarantine)), origin: 'untrusted', labels };
    }
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT origin, labels FROM blobs WHERE sha256 = ?').get([from.blob]),
    );
    if (row === undefined) throw new XinuError('not_found', 'no such file');
    const data = await Array.fromAsync(this.#blobs().open(from.blob));
    return {
      data: Buffer.concat(data),
      origin: row['origin'] as Origin,
      labels: JSON.parse(String(row['labels'])) as Labels,
    };
  }

  labelsOf(runId: string, relPath: string): FileRecord {
    const digest = sha256(readFileSync(join(this.#root(runId), relPath)));
    const found = this.#records(runId).find((r) => r.relPath === relPath && r.sha256 === digest);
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
    const kept = this.#records(runId).filter((old) => {
      if (!existsSync(join(root, old.relPath))) return false;
      if (!paths.has(old.relPath)) return true;
      const now = sha256(readFileSync(join(root, old.relPath)));
      return old.sha256 === now && !records.some((r) => r.relPath === old.relPath && r.sha256 === now);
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
    return plainFiles(this.#root(runId)).filter((path) => {
      try {
        return this.labelsOf(runId, path).origin === 'untrusted';
      } catch {
        return true;
      }
    });
  }

  async sweep(keep: (runId: string) => boolean): Promise<void> {
    for (const name of readdirSync(this.#folder))
      if (RUN_ID.test(name) && !keep(name)) await this.remove(name);
  }

  remove(runId: string): Promise<void> {
    const root = this.#root(runId);
    if (existsSync(root)) {
      unlock(root);
      rmSync(root, { recursive: true, force: true });
    }
    return Promise.resolve();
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
  return AREAS.flatMap(inside);
}

/** Who has no right to look into a folder can delete nothing in it: a job can take it away, and copies have none to write. */
export function unlock(folder: string): void {
  chmodSync(folder, 0o700);
  for (const e of readdirSync(folder, { withFileTypes: true }))
    if (e.isDirectory()) unlock(join(folder, e.name));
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

/** One plain name out of what a sender called the file. */
export function safeName(given: string): string {
  const plain = basename(given.normalize('NFC').replaceAll('\\', '/'))
    // eslint-disable-next-line no-control-regex
    .replaceAll(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^[.\s-]+/, '');
  const end = extname(plain).slice(0, 20);
  return plainName(
    `${plain.slice(0, plain.length - extname(plain).length).slice(0, MAX_NAME) || 'file'}${end}`,
  );
}

function freeName(folder: string, name: string): string {
  const end = extname(name);
  const stem = name.slice(0, name.length - end.length);
  for (let n = 1; ; n++) {
    const free = n === 1 ? name : `${stem}-${n}${end}`;
    if (!existsSync(join(folder, free))) return free;
  }
}
