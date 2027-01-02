import './not-the-owners.ts';
import './no-lock.ts';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { Labels, MessageBlock } from '@xinu/proto';
import { unlock } from '../../src/engine/workspace.ts';
import { idMaker } from '../../src/ids.ts';
import { type Logger, createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { FileBlobStore } from '../../src/store/blobs.ts';
import { type DataDir, openDataDir } from '../../src/store/datadir.ts';
import type { OpenedStore, StoreOptions } from '../../src/store/index.ts';
import { FakeClock } from './fake-clock.ts';
import { GONE, onEnd } from './on-end.ts';
import { readyStore } from './ready-store.ts';
import { withoutHost } from '../../src/policy/host-view.ts';

/** A data folder that is gone when the test ends. */
export function tempRoot(t: TestContext): string {
  const parent = mkdtempSync(join(tmpdir(), 'xd-'));
  onEnd(t, () => {
    // A copy of a skill is only read, and its folders let nothing be deleted either.
    unlock(parent);
    rmSync(parent, GONE);
  });
  return join(parent, 'data');
}

export const NO_LABELS: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
/** A device that a test only has to name. */
export const DEVICE = 'dev_01JZ0000000000000000000000';
/** A card that a test only has to name. */
export const CARD = 'crd_01JZ0000000000000000000000';
export const typed = (text: string): MessageBlock[] => [{ type: 'text', text, inputKind: 'typed' }];

export interface TempStore {
  dir: DataDir;
  clock: FakeClock;
  log: Logger;
  lines: string[];
  store: OpenedStore;
  blobs: FileBlobStore;
  newId: ReturnType<typeof idMaker>;
  /** Makes a thread and gives its id. */
  thread(o?: { space?: string; archived?: boolean }): string;
  /** Closes the store, unless it is closed. */
  close(): void;
  /** Closes the store and opens it again. */
  reopen(): void;
  /** Closes the store and reads the file without it. */
  raw<T>(fn: (db: DatabaseSync) => T): T;
  /** Every byte on the disk and in the log, as text. */
  everything(): string;
}

export function tempStore(t: TestContext, o: Partial<StoreOptions> = {}): TempStore {
  const dir = o.dir ?? openDataDir(tempRoot(t));
  const clock = new FakeClock();
  const redactor = new PatternRedactor();
  const lines: string[] = [];
  const log = createLogger({ write: (l) => lines.push(l), clock, redactor });
  const newId = idMaker(clock);
  const open = (): OpenedStore => withoutHost(readyStore({ dir, clock, redactor, log, ...o }));
  let closed = false;
  const s: TempStore = {
    ...{ dir, clock, log, lines, newId, store: open() },
    blobs: new FileBlobStore({ dir: dir.blobs, store: () => s.store, clock }),
    thread({ space = 'work', archived = false } = {}) {
      const id = newId('thr');
      s.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, archived_at, created_at)
             VALUES (?, 'main', ?, 'A thread', 1, ?, '[]', ?, ?)`,
          )
          .run([id, space, JSON.stringify(NO_LABELS), archived ? clock.now() : null, clock.now()]),
      );
      return id;
    },
    close() {
      if (!closed) s.store.close();
      closed = true;
    },
    reopen() {
      s.close();
      s.store = open();
      closed = false;
    },
    raw(fn) {
      s.close();
      const db = new DatabaseSync(dir.database);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    },
    everything() {
      const files = readdirSync(dir.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
      return [...files.map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')), ...lines].join('\n');
    },
  };
  onEnd(t, () => s.close());
  return s;
}

/** Random numbers from a seed, so that a failure can be repeated. */
export function randomFrom(seed: number): (below: number) => number {
  let a = seed >>> 0;
  return (below) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % below;
  };
}

export const codeIs =
  (code: string) =>
  (e: unknown): boolean =>
    (e as { code?: unknown }).code === code;

/** Text that looks like a secret of the given form. Made here, so that no file of the repository holds one. */
export const fake = (before: string, length: number, seed = 1): string => {
  const random = randomFrom(seed);
  const signs = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return `${before}a7${Array.from({ length: length - 2 }, () => signs[random(signs.length)]).join('')}`;
};
