import type { ImportKind, Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { idMaker } from '../../ids.ts';
import type { Logger } from '../../log.ts';
import type { Clock, Redactor } from '../../ports.ts';
import { Registry } from '../../registry.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import type { Reader } from '../../engine/rows.ts';

export type ImportState = 'reading' | 'ready' | 'failed';
export interface ImportJob {
  importId: string;
  deviceId: string;
  /**
   * Writes what the owner sees of it. `also`: in the same transaction. `keepsInput`: another import of the same thing can
   * follow, so what names it stays.
   */
  report(r: JsonObject, state: ImportState, o?: { also?: (t: Tx) => void; keepsInput?: true }): void;
  /** Aborted when the owner stops this import. */
  signal: AbortSignal;
}
/** Reads what somebody hands over. All that it finds becomes proposals. After a crash `start` is called again. */
export interface Importer<B = JsonObject> {
  kind: ImportKind;
  /** What was handed over is not kept once it is read: it can hold more than the owner knows of. */
  readOnce?: true;
  /** It takes long, so its own module takes it up again after a stop, and has it end before one. */
  isLong?: true;
  /** Before anything is kept: refuses a body that is none, or names a file that this device does not have. */
  check(r: Reader, body: JsonObject, deviceId: string): void;
  start(body: B, job: ImportJob): Promise<void>;
}
export interface Importers {
  /** In `wire`, through `Host.extend`. */
  register(i: Importer): void;
  /** Takes up what a stop cut off, of a kind that takes long. */
  again(kind: ImportKind): Promise<void>;
  /** Before a stop: those that take long end at the next file, and go on at the next start. */
  close(): Promise<void>;
}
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

  /** Keeps what was handed over. The reading begins after the commit. */
  add(t: Tx, kind: ImportKind, input: JsonObject, deviceId: string): string {
    const importer = importers.get(kind);
    if (importer === undefined) throw new XinuError('unsupported', 'this version cannot import this yet');
    importer.check(t, input, deviceId);
    const blobs = this.#o.blobs();
    const kept = Buffer.from(JSON.stringify({ input, deviceId }));
    const { sha256 } = blobs.putIn(t, kept, {
      ...{ mediaType: 'application/json', origin: 'imported' },
      labels: { spaces: [], private: true, untrusted: true, privateSources: [] },
    });
    blobs.addRef(t, sha256);
    // An id without its prefix is a ULID.
    const id = `imp_${this.#o.newId('prp').slice('prp_'.length)}`;
    t.prepare(
      `INSERT INTO imports (id, kind, state, source_blob, report, created_at) VALUES (?, ?, 'reading', ?, '{}', ?)`,
    ).run([id, kind, sha256, this.#o.clock.now()]);
    return id;
  }

  read(r: Reader, id: string): { id: string; kind: ImportKind; state: ImportState; report: Json } {
    const row = r.prepare('SELECT id, kind, state, report FROM imports WHERE id = ?').get([id]);
    if (row === undefined) throw new XinuError('not_found', 'no such import');
    return {
      ...{ id, kind: row['kind'] as ImportKind, state: row['state'] as ImportState },
      report: JSON.parse(String(row['report'])) as Json,
    };
  }

  /** What was handed over for an import, and by which device, while it is still kept. */
  async inputOf(id: string): Promise<{ input: JsonObject; deviceId: string } | null> {
    const row = this.#o
      .store()
      .readTx((r) => r.prepare('SELECT source_blob FROM imports WHERE id = ?').get([id]));
    const blob = row?.['source_blob'];
    if (typeof blob !== 'string') return null;
    return JSON.parse(await textOf(this.#o.blobs(), blob)) as { input: JsonObject; deviceId: string };
  }
  /** Writes more into the report of one that is over. */
  note(t: Tx, id: string, more: JsonObject): void {
    const { report } = this.read(t, id);
    t.prepare('UPDATE imports SET report = ? WHERE id = ?').run([
      ...[JSON.stringify({ ...(report as JsonObject), ...more }), id],
    ]);
  }

  /** At start: what a crash cut off. */
  async resume(): Promise<void> {
    for (const { id, kind } of this.#cutOff()) {
      const importer = importers.get(kind);
      if (importer !== undefined && importer.isLong !== true) await this.go(id);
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
   * What it has asked for stays, and its report says that it is not whole. One that is over takes no notice. The word is
   * kept until that report is written: one that waits for its turn after a start, or is cut off once more, ends too.
   */
  stop(id: string): void {
    this.#running.get(id)?.stop.abort();
    const isOpen = this.#o.store().tx((t) => {
      if (!isReading(t, id)) return false;
      t.prepare('UPDATE imports SET report = ? WHERE id = ?').run([JSON.stringify({ stopped: true }), id]);
      return true;
    });
    if (isOpen) void this.go(id);
  }

  async #read(id: string, signal: AbortSignal): Promise<void> {
    const row = this.#o
      .store()
      .readTx((r) => r.prepare('SELECT kind, state, source_blob FROM imports WHERE id = ?').get([id]));
    if (row?.['state'] !== 'reading') return;
    const importer = importers.get(row['kind'] as ImportKind);
    const report: ImportJob['report'] = (r, state, { also, keepsInput } = {}) =>
      this.#o.store().tx((t) => {
        // It was purged meanwhile, and nothing of it is told any more.
        if (!isReading(t, id)) return;
        also?.(t);
        const { value } = this.#o.redactor().redactJson(r, 'store', { thread: null });
        t.prepare('UPDATE imports SET report = ?, state = ? WHERE id = ?').run([
          ...[JSON.stringify(value), state, id],
        ]);
        if (importer?.readOnce !== true || state === 'reading' || keepsInput === true) return;
        const blob = t.prepare('SELECT source_blob FROM imports WHERE id = ?').get([id])?.['source_blob'];
        if (typeof blob !== 'string') return;
        t.prepare('UPDATE imports SET source_blob = NULL WHERE id = ?').run([id]);
        this.#o.blobs().dropNow(t, blob);
      });
    try {
      if (importer === undefined)
        throw new XinuError('unsupported', 'this version cannot import this any more');
      const kept = JSON.parse(await textOf(this.#o.blobs(), String(row['source_blob']))) as {
        input: JsonObject;
        deviceId: string;
      };
      await importer.start(kept.input, { importId: id, deviceId: kept.deviceId, report, signal });
    } catch (e) {
      if (signal.reason === CLOSING) return;
      if (!(e instanceof XinuError)) this.#o.log().error('bots.import', e, { importId: id });
      const known = e instanceof XinuError;
      report(
        {
          error: known ? e.code : 'internal',
          message: known ? e.message : 'the import failed',
          ...(known && e.details !== undefined ? { details: e.details } : {}),
        },
        'failed',
      );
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
