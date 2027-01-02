import type { ImportKind, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type { Clock, Redactor } from '../../ports.ts';
import { Registry } from '../../registry.ts';
import { SWEEP_AGE_MS } from '../../store/blobs.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import type { Reader } from '../../engine/rows.ts';
import { closeArchives, fillArchives, settleArchives } from './archives.ts';
import { recoverReports } from './chats/earlier-reports.ts';
import { forgetNames } from './chats/names.ts';
import { type Handed, forgetInput, putInput } from './handed.ts';
import { dropParts, savedOf, withParts } from './parts.ts';

export type ImportState = 'reading' | 'ready' | 'failed';
export interface ImportJob {
  importId: string;
  deviceId: string;
  /** What this program has written beside the body: by `prepare`, or by the import that this one follows. */
  more: JsonObject;
  /**
   * Writes what the owner sees. In the same transaction, `also` can then queue a proposal and set its id on the
   * report. With `keepsInput` another import of the same thing can follow, so what names it stays, with this beside it.
   */
  report(
    r: JsonObject,
    state: ImportState,
    o?: { also?: (t: Tx) => void; keepsInput?: (t: Tx) => JsonObject },
  ): void;
  /** Aborted when the owner stops this import. */
  signal: AbortSignal;
}
/** What was handed over, as it may be written down. */
export interface Prepared {
  input: JsonObject;
  /** For `ImportJob.more`. */
  more: JsonObject;
  /** With the row of the import. */
  write(t: Tx, importId: string): void;
  /** That transaction did not commit. */
  undo(): Promise<void>;
}
/** Reads what somebody hands over. All that it finds becomes proposals. After a crash `start` is called again. */
export interface Importer<B = JsonObject> {
  kind: ImportKind;
  /** What was handed over is not kept once it is read: it can hold more than the owner knows of. */
  readOnce?: true;
  /** It takes long, so its own module takes it up again after a stop, and has it end before one. */
  isLong?: true;
  /** The digest of an upload that it reads, by which a purge finds the file. */
  archiveOf?(body: JsonObject): string | null;
  /** Before the first write of a body whose own words can hold a secret. Null: it holds no words. */
  prepare?(body: JsonObject): Promise<Prepared | null>;
  /** Before anything is kept: refuses a body that is none, or names a file that this device does not have. */
  check(r: Reader, body: JsonObject, deviceId: string): void;
  start(body: B, job: ImportJob): Promise<void>;
}
export interface Importers {
  /** In `wire`, through `Host.extend`. */
  register(i: Importer): void;
  /** Begins one that this program itself wants, for the device whose owner has asked for the first of its kind. */
  begin(kind: ImportKind, input: JsonObject): string;
  /** For a tool of a bot that brings something in. What is read becomes a proposal all the same. */
  add(t: Tx, kind: ImportKind, input: JsonObject, deviceId: string, o?: { more?: JsonObject }): string;
  go(id: string): Promise<void>;
  read(r: Reader, id: string): { state: ImportState; report: Json };
  /** In a transaction, and `stopped` after it. */
  stop(t: Tx, id: string): void;
  stopped(id: string): void;
  /** Takes up what a stop cut off, of a kind that takes long. */
  again(kind: ImportKind): Promise<void>;
  /** Before a stop: those that take long end at the next file, and go on at the next start. */
  close(): Promise<void>;
  /** Forgets what names the folder or the archive of an import that has been over for a day, whoever still wants it. */
  tidy(kind: ImportKind): void;
}
/** So often one that takes long begins without having come to an end or to a stop in good order. */
export const MOST_STARTS = 2;
/** The reason of a signal that a stop of the program has aborted, and not the owner. */
export const CLOSING = 'closing';
declare module '../../host.ts' {
  interface PortMap {
    importers: Importers;
  }
}

const importers = new Registry<ImportKind, Importer>('importer');

/** Whether an import still goes on. A purge ends one from outside, also while it is read. */
export const isReading = (r: Reader, id: string): boolean =>
  r.prepare("SELECT 1 AS n FROM imports WHERE id = ? AND state = 'reading'").get([id]) !== undefined;
/** The same for one that writes, in the transaction of the write: the owner has not stopped it either. */
export const goesOn = (r: Reader, id: string): boolean =>
  r
    .prepare(
      "SELECT 1 AS n FROM imports WHERE id = ? AND state = 'reading' AND ifnull(report ->> '$.stopped', 0) = 0",
    )
    .get([id]) !== undefined;
/** Whether the owner has had it purged. One that was read for a moment has at least an empty list. */
export const isPurged = (r: Reader, id: string): boolean =>
  r.prepare("SELECT 1 AS n FROM imports WHERE id = ? AND state <> 'reading' AND report = '{}'").get([id]) !==
  undefined;
/** Whether something else than a purge has ended it while it was read, as a value does that is taken back. Its list stays. */
export const isCutOff = (r: Reader, id: string): boolean =>
  r
    .prepare(
      "SELECT 1 AS n FROM imports WHERE id = ? AND state = 'failed' AND json_type(report, '$.items') = 'array'",
    )
    .get([id]) !== undefined;

/** What names the folder is there no more: it was purged, its day is over, or it was in no backup. */
export const folderGone = (): XinuError =>
  new XinuError('conflict', 'the folder has to be picked once more', { reason: 'folder_gone' });
/** What a report says of an error that has ended the import. */
export const faultOf = (e: unknown): { error: string; message: string; details?: JsonObject } =>
  e instanceof XinuError
    ? {
        ...{ error: e.code, message: e.message },
        ...(e.details === undefined ? {} : { details: e.details }),
      }
    : { error: 'internal', message: 'the import failed' };

export interface ImportParts {
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  redactor: () => Redactor;
  log: () => Logger;
  newId: ReturnType<typeof idMaker>;
}

/** The imports of the owner: a row for each, which says how far it is and what became of it. */
export class Imports implements Importers {
  readonly #o: ImportParts;
  /** Under way in this process. */
  readonly #running = new Map<string, { done: Promise<void>; stop: AbortController; isLong: boolean }>();
  #isClosing = false;

  constructor(o: ImportParts) {
    this.#o = o;
  }

  register(i: Importer): void {
    importers.add(i.kind, i);
  }

  requireFolder(): void {
    if (importers.get('folder') === undefined)
      throw new XinuError('unsupported', 'this version cannot import folders yet');
  }

  /** Before the transaction of `add`: takes the secrets out of what may hold some. */
  async prepare(kind: ImportKind, input: JsonObject): Promise<Prepared | null> {
    return (await importers.get(kind)?.prepare?.(input)) ?? null;
  }

  /** Keeps what was handed over. The reading begins after the commit. `more`: for `ImportJob.more`. */
  add(
    t: Tx,
    kind: ImportKind,
    input: JsonObject,
    deviceId: string,
    { prepared = null, more = {} }: { prepared?: Prepared | null; more?: JsonObject } = {},
  ): string {
    const importer = importers.get(kind);
    if (importer === undefined) throw new XinuError('unsupported', 'this version cannot import this yet');
    importer.check(t, input, deviceId);
    const sha256 = putInput(t, this.#o.blobs(), {
      ...{ input: prepared?.input ?? input, deviceId },
      more: { ...more, ...prepared?.more },
    });
    // An id without its prefix is a ULID.
    const id = `imp_${this.#o.newId('prp').slice('prp_'.length)}`;
    t.prepare(
      `INSERT INTO imports (id, kind, state, source_blob, report, created_at, archive, came_from)
       VALUES (?1, ?2, 'reading', ?3, '{}', ?4, ?5, ?5)`,
    ).run([id, kind, sha256, this.#o.clock.now(), importer.archiveOf?.(input) ?? null]);
    prepared?.write(t, id);
    return id;
  }
  read(r: Reader, id: string): { id: string; kind: ImportKind; state: ImportState; report: Json } {
    const found = this.#stored(r, id);
    if (found.kind !== 'folder') return found;
    // Keep the purge marks in storage. The list and the report need only the words they describe.
    const { card, earlierKeys, ...report } = found.report;
    void [card, earlierKeys];
    const items = report['items'];
    if (Array.isArray(items))
      report['items'] = items.map((item) => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
        const { talks, of, chats, ...line } = item;
        void [talks, of, chats];
        return line;
      });
    return { ...found, report };
  }
  #stored(r: Reader, id: string): { id: string; kind: ImportKind; state: ImportState; report: JsonObject } {
    // While it is read, what it has said so far is its own. Whoever asks meanwhile only wants to know whether it is over.
    const row = r
      .prepare(
        `SELECT id, kind, state,
           iif(state = 'reading', json_remove(report, '$.items', '$.starts'), json_remove(report, '$.fetches')) AS report
         FROM imports WHERE id = ?`,
      )
      .get([id]);
    if (row === undefined) throw new XinuError('not_found', 'no such import');
    const state = row['state'] as ImportState;
    const report = JSON.parse(String(row['report'])) as JsonObject;
    return {
      ...{ id, kind: row['kind'] as ImportKind, state },
      report: state === 'reading' ? report : withParts(r, id, report),
    };
  }

  /** What was handed over for an import, and by which device, while it is still kept. */
  async inputOf(id: string): Promise<Handed | null> {
    const row = this.#o
      .store()
      .readTx((r) => r.prepare('SELECT source_blob FROM imports WHERE id = ?').get([id]));
    const blob = row?.['source_blob'];
    if (typeof blob !== 'string') return null;
    return JSON.parse(await textOf(this.#o.blobs(), blob)) as Handed;
  }
  /** Writes more into the report of one that is over. */
  note(t: Tx, id: string, more: JsonObject): void {
    const { report } = this.#stored(t, id);
    t.prepare('UPDATE imports SET report = ? WHERE id = ?').run([JSON.stringify({ ...report, ...more }), id]);
    dropParts(t, id);
  }

  /** At start: what a crash cut off, also of a removal. */
  async resume(): Promise<void> {
    this.#settle();
    for (const { id, kind } of this.#cutOff()) {
      const importer = importers.get(kind);
      if (importer !== undefined && importer.isLong !== true) await this.go(id);
    }
  }
  begin(kind: ImportKind, input: JsonObject): string {
    const id = this.#o.store().tx((t) => this.add(t, kind, input, ''));
    void this.go(id);
    return id;
  }
  /** Archives that nobody waits for any more, and files whose row has gone without them. */
  #settle(): void {
    const { store, blobs, log } = this.#o;
    try {
      store().tx((t) => {
        if (recoverReports(t, blobs())) forgetNames(t, blobs());
        fillArchives(t, blobs());
        settleArchives(t, blobs());
      });
      blobs().dropOrphans();
    } catch (e) {
      log().error('bots.import', e);
    }
  }
  async again(kind: ImportKind): Promise<void> {
    for (const x of this.#cutOff()) if (x.kind === kind) await this.go(x.id);
  }
  #cutOff(): { id: string; kind: ImportKind }[] {
    return this.#o
      .store()
      .readTx((r) =>
        r.prepare("SELECT id, kind FROM imports WHERE state = 'reading' ORDER BY created_at, id").all(),
      )
      .map((x) => ({ id: String(x['id']), kind: x['kind'] as ImportKind }));
  }
  async close(): Promise<void> {
    this.#isClosing = true;
    const long = [...this.#running.values()].filter((x) => x.isLong);
    for (const { stop } of long) stop.abort(CLOSING);
    await Promise.all(long.map((x) => x.done));
  }

  tidy(kind: ImportKind): void {
    if (importers.get(kind)?.readOnce !== true) return;
    const { store, clock, blobs } = this.#o;
    const sweepBefore = clock.now() - SWEEP_AGE_MS;
    const old = store().readTx((r) =>
      r
        .prepare(
          `SELECT id FROM imports WHERE kind = ? AND state <> 'reading' AND created_at <= ?
             AND (source_blob IS NOT NULL OR archive IS NOT NULL)`,
        )
        .all([kind, sweepBefore]),
    );
    store().tx((t) => {
      const ids = old.map(({ id }) => String(id));
      for (const id of ids) forgetInput(t, blobs(), id);
      closeArchives(t, ids);
      settleArchives(t, blobs());
    });
  }

  /** Reads it, unless that is done or under way. It never throws: what went wrong stands in the report. */
  go(id: string): Promise<void> {
    const there = this.#running.get(id);
    if (there !== undefined) return there.done;
    const row = this.#o
      .store()
      .readTx((r) =>
        r.prepare("SELECT kind, report ->> '$.stopped' AS stopped FROM imports WHERE id = ?").get([id]),
      );
    const isLong = importers.get(row?.['kind'] as ImportKind)?.isLong === true;
    if (isLong && this.#isClosing) return Promise.resolve();
    const stop = new AbortController();
    if (Number(row?.['stopped'] ?? 0) === 1) stop.abort();
    const done = this.#read(id, stop.signal)
      .catch((e: unknown) => this.#o.log().error('bots.import', e, { importId: id }))
      .finally(() => this.#running.delete(id));
    this.#running.set(id, { done, stop, isLong });
    return done;
  }

  /**
   * The owner's word, in the transaction that answers them. What it has asked for stays, and its report says that it is not
   * whole. One that is over takes no notice. The word is kept until that report is written: one that waits for its turn
   * after a start, or is cut off once more, ends too.
   */
  stop(t: Tx, id: string): void {
    t.prepare(
      "UPDATE imports SET report = json_set(report, '$.stopped', json('true')) WHERE id = ? AND state = 'reading'",
    ).run([id]);
  }
  /** After that commit: the one that is read hears of it, and one that is not is ended. */
  stopped(id: string): void {
    this.#running.get(id)?.stop.abort();
    void this.go(id);
  }

  /**
   * Counts a start in the row, where a crash leaves it. What may have ended the program twice does not get a third try by
   * itself: Xinu Bot would never come up again.
   */
  #begins(id: string, signal: AbortSignal): void {
    const starts = this.#o.store().tx((t) =>
      t
        .prepare(
          `UPDATE imports SET report = json_set(report, '$.starts', ifnull(report ->> '$.starts', 0) + 1)
           WHERE id = ? AND state = 'reading' RETURNING report ->> '$.starts' AS starts`,
        )
        .get([id]),
    );
    if (Number(starts?.['starts'] ?? 0) <= MOST_STARTS || signal.aborted) return;
    throw new XinuError(
      'conflict',
      'Xinu Bot has ended twice while it read this, so it does not go on with it by itself. Import it again to try once more',
      { reason: 'ended_twice' },
    );
  }
  /** A stop of the program in good order is no crash. */
  #endsInOrder(id: string): void {
    this.#o.store().tx((t) =>
      t
        .prepare(
          `UPDATE imports SET report = json_set(report, '$.starts', (report ->> '$.starts') - 1)
           WHERE id = ? AND state = 'reading' AND report ->> '$.starts' > 0`,
        )
        .run([id]),
    );
  }

  async #read(id: string, signal: AbortSignal): Promise<void> {
    const row = this.#o
      .store()
      .readTx((r) => r.prepare('SELECT kind, state, source_blob FROM imports WHERE id = ?').get([id]));
    if (row?.['state'] !== 'reading') return;
    const importer = importers.get(row['kind'] as ImportKind);
    let handed: Handed | null = null;
    const report: ImportJob['report'] = (r, state, { also, keepsInput } = {}) =>
      this.#o.store().tx((t) => {
        // Of one that was purged meanwhile nothing is told any more.
        if (!isReading(t, id) && !isCutOff(t, id)) return;
        const { value } = this.#o.redactor().redactJson(r, 'store', { thread: null });
        t.prepare('UPDATE imports SET report = ?, state = ? WHERE id = ?').run([
          ...[JSON.stringify(value), state, id],
        ]);
        if (state !== 'reading') dropParts(t, id);
        const before = r['proposalId'];
        also?.(t);
        const proposalId = r['proposalId'];
        if (typeof proposalId === 'string' && proposalId !== before) {
          // The offer needs the stored report first. Preserve any changes made to that row by the callback.
          const patch = this.#o.redactor().redactJson({ proposalId }, 'store', { thread: null });
          t.prepare('UPDATE imports SET report = json_patch(report, ?) WHERE id = ?').run([
            JSON.stringify(patch.value),
            id,
          ]);
        }
        if (importer?.readOnce !== true || state === 'reading') return;
        forgetInput(t, this.#o.blobs(), id);
        if (keepsInput !== undefined && handed !== null) {
          const again = putInput(t, this.#o.blobs(), { ...handed, more: keepsInput(t) });
          t.prepare('UPDATE imports SET source_blob = ? WHERE id = ?').run([again, id]);
        }
        settleArchives(t, this.#o.blobs());
      });
    try {
      if (importer === undefined)
        throw new XinuError('unsupported', 'this version cannot import this any more');
      handed = await this.inputOf(id);
      if (handed === null) throw folderGone();
      if (importer.isLong === true) this.#begins(id, signal);
      const { input, deviceId, more = {} } = handed;
      await importer.start(input, { importId: id, deviceId, more, report, signal });
    } catch (e) {
      if (signal.reason === CLOSING) return this.#endsInOrder(id);
      if (!(e instanceof XinuError)) this.#o.log().error('bots.import', e, { importId: id });
      // What it has asked for waits all the same, so its list stays.
      const items = this.#o.store().readTx((r) => savedOf(r, id).items);
      report({ ...faultOf(e), ...(items.length === 0 ? {} : { items: items as unknown as Json }) }, 'failed');
    }
  }
}

export async function textOf(
  blobs: BlobStore,
  sha256: string,
  maxBytes = Number.MAX_SAFE_INTEGER,
): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of blobs.open(sha256)) {
    size += part.byteLength;
    if (size > maxBytes)
      throw new XinuError('invalid_argument', `the file has more than ${maxBytes} bytes`, { maxBytes });
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}
