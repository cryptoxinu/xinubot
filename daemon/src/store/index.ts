import { randomBytes } from 'node:crypto';
import { existsSync, rmSync, statSync } from 'node:fs';
import type { Json, MessageBlock } from '@xinu/proto';
import { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock, Redactor } from '../ports.ts';
import { type CardPatch, type NewCard, putCard, updateCard } from './cards.ts';
import { type DataDir, touchPrivate } from './datadir.ts';
import type { SqlDriver, Statement } from './driver.ts';
import { openDatabase } from './driver-node-sqlite.ts';
import { type EventQuery, type NewEvent, append, readEvents } from './events.ts';
import { compact } from './fts.ts';
import { HOST_TABLES } from './host-tables.ts';
import { type InboxCounts, countInbox, noteInbox } from './inbox.ts';
export { THREAD_OF_PROPOSAL } from './inbox.ts';
import {
  type NewMessage,
  type OwnerMessage,
  type ViewTap,
  acceptOwnerMessage,
  acceptViewTap,
  putMessage,
} from './messages.ts';
import { type Migration, migrate, shippedMigrations } from './migrate.ts';
import { type ClientOp, type OpAnswer, type TransientOp, claimOp, findOp, setOp, storeOp } from './ops.ts';
import {
  type ClosedAnswer,
  type ReadBefore,
  answerClosed,
  forgetBody,
  readAgain,
  rewriteEvents,
  rewriteMessage,
  rewriteUnsent,
} from './rewrite.ts';
import { type StateQuery, asStored, putState, readStates, stateHead, unsentWith } from './owner-state.ts';
import {
  type EventRow,
  MODULE_ACCESS,
  type Open,
  type OwnerStateRow,
  READ_ONLY,
  bound,
  cleaned,
  fail,
  text,
  usable,
  whole,
} from './tx.ts';

export type { BlobStore } from './blobs.ts';
export { cardRecord, isMaker } from './cards.ts';
export { MAX_ITEM_BYTES, eventRow, fitting } from './events.ts';
export { cardWaits } from './inbox.ts';
export type { CardContent, CardPatch, EngineContent, NewCard } from './cards.ts';
export type { DataDir } from './datadir.ts';
export type { Row, SqlDriver, SqlParams, SqlValue, Statement } from './driver.ts';
export type { NewEvent } from './events.ts';
export type { InboxCounts } from './inbox.ts';
export type { NewMessage, OwnerMessage, ViewTap } from './messages.ts';
export type { OwnTable } from './purge.ts';
export type { ClientOp, OpAnswer, TransientOp } from './ops.ts';
export type { EventRow, OwnerStateRow } from './tx.ts';

/** What a module may do inside one transaction. It stops working when the transaction ends. */
export interface Tx {
  /** For the lane that owns a table. The tables of the store itself are refused; text goes through `clean`. */
  prepare(sql: string): Statement;
  /**
   * The words of a conversation as they may be stored; null: they are of none. A text that is JSON goes through
   * `cleanJson`, which leaves what holds a record together.
   */
  clean(text: string, thread: string | null): string;
  cleanJson(value: Json, thread: string | null): Json;
  append(e: NewEvent): EventRow;
  acceptOwnerMessage(m: OwnerMessage): { messageId: string; runId: string; seq: number };
  /** A tap on a view that asks the bot: the word of a program, and a run that the owner has started. */
  acceptViewTap(m: ViewTap): { messageId: string; runId: string; seq: number };
  putMessage(m: NewMessage): void;
  /** Changes what a stored message says, with an event for each block that is another one. */
  rewriteMessage(id: string, blocks: readonly MessageBlock[]): void;
  /**
   * Gives a message of the owner to a run once more, and says which. Null: its thread is archived. `starts: false`: the
   * next run reads it, and none begins now.
   */
  readAgain(id: string, o?: { starts: boolean; why?: ReadBefore }): string | null;
  /** The owner's answer to words that came while their app was closed. Of any other message the mark stays as it is. */
  answerClosed(id: string, proof: ClosedAnswer): void;
  /** Takes content out of the stored events that hold this text, or of all, and gives their numbers. `threads`: of these alone. */
  rewriteEvents(
    holding: string | null,
    change: (payload: Json, event: Pick<EventRow, 'type' | 'at' | 'threadId'>) => Json,
    threads?: readonly string[],
    within?: readonly [number, number],
  ): number[];
  /** Changes what the owner has typed and not sent in these threads. */
  rewriteUnsent(threads: readonly string[], change: (value: Json, threadId: string) => Json): void;
  /** Keeps no digest of the request that brought this message or this answer on a card: a value was found in it after all. */
  forgetBody(id: string): void;
  /** Commit a claimed transient operation's state with the changes it describes. */
  setOp: Store['setOp'];
  putCard(c: NewCard): string;
  updateCard(id: string, patch: CardPatch): void;
  putState(s: { key: string; value: Json | null; deviceId: string }): OwnerStateRow;
  /** Does `fn` as a part: when it throws, that part alone is taken back, and the error goes on to the caller. */
  savepoint<T>(fn: () => T): T;
}

export interface Store {
  tx<T>(fn: (t: Tx) => T): T;
  /** Runs a mutation once. The same operation again gives the stored answer and writes nothing (R-010). */
  runOp(op: ClientOp, fn: (t: Tx) => OpAnswer): OpAnswer & { repeated: boolean };
  /** The stored answer of an operation, or null when it is new. */
  findOp(op: ClientOp): OpAnswer | null;
  claimOp(op: Omit<ClientOp, 'bodyDigest'>): { claimed: boolean; op: TransientOp };
  setOp(op: Omit<ClientOp, 'bodyDigest'>, patch: Partial<TransientOp>): void;
  readTx<T>(fn: (r: Pick<SqlDriver, 'prepare'>) => T): T;
  readEvents(q: EventQuery): EventRow[];
  head(): { epoch: number; seq: number };
  /** `goOn` is asked every 256 pages; on a no the copy is given up and its file removed. */
  snapshotInto(path: string, goOn?: () => boolean): Promise<void>;
  /** Writes the file anew, without what was deleted from it. For a purge. */
  compact(): void;
  /** `also`: what changes with it, in the same transaction. */
  bumpEpoch(reason: 'restore', atLeast: number, also?: (t: Tx, epoch: number) => void): number;
  onCommit(fn: (events: EventRow[]) => void): () => void;
  ownerState(q: StateQuery): OwnerStateRow[];
  /** Where unsent text has this file attached, and as what. */
  unsentWith(sha256: string): { threadId: string; mediaType: string }[];
  /** The newest `stateSeq`. */
  stateHead(): number;
  onState(fn: (rows: OwnerStateRow[]) => void): () => void;
  /** What waits for the owner, as this device may see it (R-127). Null: all of it, which names nothing. */
  inbox(deviceId: string | null): InboxCounts;
}
export interface OpenedStore extends Store {
  close(): void;
}

export interface StoreOptions {
  dir: DataDir;
  clock: Clock;
  redactor: Redactor;
  log: Logger;
  migrations?: readonly Migration[];
  /** For tests that stop the process at a chosen write. */
  openDriver?: typeof openDatabase;
}

const BUSY_MS = 5000;
const COPY_PAGES = 256;
/** Each setting with the value it must read back as. */
const SETTINGS = [
  ['locking_mode', 'EXCLUSIVE', 'exclusive'],
  ['journal_mode', 'WAL', 'wal'],
  ['synchronous', 'FULL', 2],
  // What counts as done outlives a power cut (R-623). Without it a Mac hands a commit to the disk, which may still hold
  // it in its own memory. It covers the folding of the log too; other systems take the setting and need nothing.
  ['fullfsync', 'ON', 1],
  ['foreign_keys', 'ON', 1],
  ['busy_timeout', String(BUSY_MS), BUSY_MS],
  ['trusted_schema', 'OFF', 0],
  // What a row held before is overwritten, not only given up.
  ['secure_delete', 'ON', 1],
  ['recursive_triggers', 'ON', 1],
  ['temp_store', 'MEMORY', 2],
] as const;

function applySettings(db: SqlDriver): void {
  for (const [name, value] of SETTINGS) db.exec(`PRAGMA ${name} = ${value}`);
  for (const [name, , wanted] of SETTINGS) {
    const got = Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];
    if (got !== wanted) fail('unsupported', `the database did not take the setting ${name}`);
  }
}

const readMeta = (db: SqlDriver, key: string): string | undefined => {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  return row === undefined ? undefined : text(row, 'value');
};

/**
 * After an unclean stop. It only reads: closing a connection that may write folds the log into the database and removes
 * it, and the next start would take the damaged file for a clean one.
 */
function checkWhole(open: typeof openDatabase, path: string): void {
  const db = open(path, { waitMs: BUSY_MS, readOnly: true });
  try {
    const found = db.prepare('PRAGMA quick_check(1)').get();
    if (found?.['quick_check'] !== 'ok') {
      fail('tool_failed', 'the database is damaged. Nothing was changed; restore a backup');
    }
  } finally {
    db.close();
  }
}

/** Opens, checks and migrates the database, once in a start. The caller holds the writer's lock. */
export function openStore(o: StoreOptions): OpenedStore {
  // An orderly stop leaves no log file behind.
  const wal = `${o.dir.database}-wal`;
  const unclean = existsSync(wal) && statSync(wal).size > 0;
  touchPrivate(o.dir.database);
  const open = o.openDriver ?? openDatabase;
  if (unclean) checkWhole(open, o.dir.database);
  const db = open(o.dir.database, { waitMs: BUSY_MS });
  try {
    applySettings(db);
    const { from, to } = migrate(db, o.migrations ?? shippedMigrations(), o.clock.now());
    db.exec(HOST_TABLES);
    db.transaction(() => {
      const first = db.prepare(
        'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      );
      for (const [key, value] of [
        ['epoch', '1'],
        ['paused', '0'],
        ['digest_key', randomBytes(32).toString('base64url')],
      ] as const) {
        first.run([key, value, o.clock.now()]);
      }
    });
    o.log.info('store.opened', { unclean, from, to });
    return new SqliteStore(db, o);
  } catch (e) {
    db.close();
    throw e;
  }
}

const OPEN = new WeakMap<Tx, Open>();

/** For the other parts of the store: what lies behind a transaction object. */
export function openOf(t: Tx): Open {
  const o = OPEN.get(t);
  if (o === undefined) return fail('conflict', 'the transaction has ended');
  usable(o);
  return o;
}

/** A value of owner state as `putState` would store it, to compare one that is sent again. */
export const stateAsStored = (t: Tx, value: Json | null): Json => asStored(openOf(t), value);

function txOf(o: Open): Tx {
  const live = <A extends unknown[], R>(fn: (o: Open, ...a: A) => R) => {
    return (...a: A): R => {
      usable(o);
      return fn(o, ...a);
    };
  };
  const operation = <A extends unknown[], R>(fn: (o: Open, ...a: A) => R) =>
    live((_, ...a: A): R => whole(o, () => fn(o, ...a)));
  const t: Tx = {
    prepare: live((_, sql: string) => bound(o, o.db.prepareFor(MODULE_ACCESS, sql))),
    clean: (words, thread) => o.redactor.redact(words, 'store', { thread }).text,
    cleanJson: (value, thread) => cleaned(o, value, { thread }),
    append: live(append),
    acceptOwnerMessage: operation(acceptOwnerMessage),
    acceptViewTap: operation(acceptViewTap),
    putMessage: operation(putMessage),
    rewriteMessage: operation(rewriteMessage),
    readAgain: operation(readAgain),
    answerClosed: operation(answerClosed),
    rewriteEvents: operation(rewriteEvents),
    rewriteUnsent: operation(rewriteUnsent),
    forgetBody: operation(forgetBody),
    setOp: live(setOp),
    putCard: operation(putCard),
    updateCard: operation(updateCard),
    putState: operation(putState),
    savepoint: (fn) => {
      usable(o);
      return whole(o, () => {
        const result = fn();
        if (result instanceof Promise) throw new TypeError('the work of a transaction must be synchronous');
        return result;
      });
    },
  };
  OPEN.set(t, o);
  return t;
}

/** For a copy that nobody else has open: takes content out of it as a purge does. No event is written and nothing cleaned. */
export function inCopy<T>(db: SqlDriver, fn: (t: Tx) => T): T {
  const refuse = (): never => fail('unsupported', 'a copy is only emptied');
  const o: Open = {
    ...{ db, clock: { now: () => 0, elapsed: () => 0, setTimer: refuse } },
    redactor: { redact: refuse, redactJson: refuse, withoutWithheld: refuse, forget: refuse } as never,
    ...{ newId: refuse, events: [], states: [], inboxTouched: false, afterCommit: [], afterRollback: [] },
    ...{ live: true, reading: false },
  };
  try {
    return db.transaction(() => fn(txOf(o)));
  } finally {
    o.live = false;
  }
}

class SqliteStore implements OpenedStore {
  readonly #db: SqlDriver;
  readonly #o: StoreOptions;
  readonly #newId: ReturnType<typeof idMaker>;
  readonly #events = new Set<(events: EventRow[]) => void>();
  readonly #states = new Set<(rows: OwnerStateRow[]) => void>();
  readonly #queue: Pick<Open, 'events' | 'states'>[] = [];
  #telling = false;
  /** Commits whose hooks run now. What these write is told behind the commit that called them. */
  #hooking = 0;
  #epoch: string | undefined;
  /** The transaction under way, and the number of reads that are. */
  #open: Open | null = null;
  #reads = 0;

  constructor(db: SqlDriver, o: StoreOptions) {
    this.#db = db;
    this.#o = o;
    this.#newId = idMaker(o.clock);
    this.#epoch = readMeta(db, 'epoch');
  }

  tx<T>(fn: (t: Tx) => T): T {
    return this.#run((_, t) => fn(t));
  }

  #run<T>(fn: (o: Open, t: Tx) => T, epoch = this.#epoch): T {
    if (this.#reads > 0) fail('conflict', 'nothing is written while a read is under way');
    const o: Open = {
      ...{ db: this.#db, clock: this.#o.clock, redactor: this.#o.redactor, newId: this.#newId },
      ...{ events: [], states: [], inboxTouched: false, afterCommit: [], afterRollback: [] },
      ...{ live: true, reading: false },
    };
    // Not null when a transaction is begun inside another one, which the driver refuses.
    const outer = this.#open;
    let result: T;
    try {
      result = this.#db.transaction(() => {
        this.#open = o;
        const r = fn(o, txOf(o));
        if (o.inboxTouched) noteInbox(o);
        if (readMeta(o.db, 'epoch') !== epoch) fail('invalid_argument', 'only a restore changes the epoch');
        return r;
      });
    } catch (e) {
      o.live = false;
      this.#open = outer;
      this.#each(o.afterRollback, 'store.after_rollback');
      throw e;
    }
    o.live = false;
    this.#open = null;
    this.#epoch = epoch;
    if (o.events.length > 0 || o.states.length > 0) this.#queue.push(o);
    this.#hooking += 1;
    try {
      this.#each(o.afterCommit, 'store.after_commit');
    } finally {
      this.#hooking -= 1;
    }
    this.#tell();
    return result;
  }

  /** The transaction is over, so a failure here is logged and changes nothing for the caller. */
  #each(fns: Iterable<() => void>, event: string): void {
    for (const fn of fns) {
      try {
        fn();
      } catch (e) {
        this.#o.log.error(event, e);
      }
    }
  }

  /** One commit after another, also when a hook or a listener writes and so causes the next one. */
  #tell(): void {
    if (this.#telling || this.#hooking > 0) return;
    this.#telling = true;
    try {
      for (let next = this.#queue.shift(); next !== undefined; next = this.#queue.shift()) {
        const { events, states } = next;
        if (events.length > 0)
          this.#each(
            [...this.#events].map((fn) => () => fn([...events])),
            'store.listener',
          );
        if (states.length > 0)
          this.#each(
            [...this.#states].map((fn) => () => fn([...states])),
            'store.listener',
          );
      }
    } finally {
      this.#telling = false;
    }
  }

  runOp(op: ClientOp, fn: (t: Tx) => OpAnswer): OpAnswer & { repeated: boolean } {
    return this.#run((o, t) => {
      const before = findOp(o.db, op);
      if (before !== null) return { ...before, repeated: true };
      return { ...storeOp(o, op, fn(t)), repeated: false };
    });
  }

  findOp(op: ClientOp): OpAnswer | null {
    return findOp(this.#db, op);
  }

  claimOp(op: Omit<ClientOp, 'bodyDigest'>): { claimed: boolean; op: TransientOp } {
    return this.#run((o) => claimOp(o, op));
  }

  setOp(op: Omit<ClientOp, 'bodyDigest'>, patch: Partial<TransientOp>): void {
    this.#run((o) => setOp(o, op, patch));
  }

  /** `fn` sees one version: it is synchronous, this is the only connection, and a write inside it is refused. */
  readTx<T>(fn: (r: Pick<SqlDriver, 'prepare'>) => T): T {
    const view = { live: true, reading: false };
    const open = this.#open;
    const outer = open?.reading ?? false;
    this.#reads += 1;
    if (open !== null) open.reading = true;
    try {
      const result = fn({ prepare: (sql) => bound(view, this.#db.prepareFor(READ_ONLY, sql)) });
      if (result instanceof Promise) throw new TypeError('the work of a read must be synchronous');
      return result;
    } finally {
      view.live = false;
      this.#reads -= 1;
      if (open !== null) open.reading = outer;
    }
  }

  readEvents(q: EventQuery): EventRow[] {
    return readEvents(this.#db, q);
  }

  head(): { epoch: number; seq: number } {
    const row = this.#db.prepare('SELECT ifnull(max(seq), 0) AS seq FROM events').get();
    return { epoch: Number(readMeta(this.#db, 'epoch')), seq: Number(row?.['seq']) };
  }

  async snapshotInto(path: string, goOn?: () => boolean): Promise<void> {
    if (existsSync(path)) fail('invalid_argument', 'a snapshot is never written over a file');
    touchPrivate(path);
    try {
      await this.#db.copyTo(path, COPY_PAGES, goOn);
    } catch (e) {
      rmSync(path, { force: true });
      rmSync(`${path}-journal`, { force: true });
      throw e;
    }
  }

  compact(): void {
    if (this.#open !== null || this.#reads > 0) fail('conflict', 'the database is in use');
    compact(this.#db);
  }

  bumpEpoch(reason: 'restore', atLeast: number, also?: (t: Tx, epoch: number) => void): number {
    if (!Number.isSafeInteger(atLeast)) fail('invalid_argument', 'an epoch is a whole number');
    const epoch = Math.max(Number(this.#epoch) + 1, atLeast);
    if (!Number.isSafeInteger(epoch)) fail('invalid_argument', 'the epoch cannot rise any further');
    this.#run((o, t) => {
      const set = o.db.prepare('UPDATE meta SET value = ? WHERE key = ?');
      set.run([String(epoch), 'epoch']);
      set.run(['1', 'paused']);
      also?.(t, epoch);
    }, String(epoch));
    this.#o.log.info('store.epoch', { reason, epoch });
    return epoch;
  }

  onCommit(fn: (events: EventRow[]) => void): () => void {
    this.#events.add(fn);
    return () => this.#events.delete(fn);
  }

  unsentWith(sha256: string): { threadId: string; mediaType: string }[] {
    return unsentWith(this.#db, sha256);
  }

  ownerState(q: StateQuery): OwnerStateRow[] {
    return readStates(this.#db, q);
  }

  stateHead(): number {
    return stateHead(this.#db);
  }

  onState(fn: (rows: OwnerStateRow[]) => void): () => void {
    this.#states.add(fn);
    return () => this.#states.delete(fn);
  }

  inbox(deviceId: string | null): InboxCounts {
    return countInbox(this.#db, deviceId);
  }

  close(): void {
    this.#db.close();
  }
}
