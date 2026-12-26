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
  /** Writes what the owner sees of it. */
  report(r: JsonObject, state: ImportState): void;
}
/** Reads what somebody hands over. All that it finds becomes proposals. After a crash `start` is called again. */
export interface Importer<B = JsonObject> {
  kind: ImportKind;
  /** Before anything is kept: refuses a body that is none, or names a file that this device does not have. */
  check(r: Reader, body: JsonObject, deviceId: string): void;
  start(body: B, job: ImportJob): Promise<void>;
}
export interface Importers {
  /** In `wire`, through `Host.extend`. */
  register(i: Importer): void;
}
declare module '../../host.ts' {
  interface PortMap {
    importers: Importers;
  }
}

const importers = new Registry<ImportKind, Importer>('importer');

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
  readonly #running = new Map<string, Promise<void>>();

  constructor(o: ImportParts) {
    this.#o = o;
  }

  register(i: Importer): void {
    importers.add(i.kind, i);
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

  /** At start: what a crash cut off. */
  async resume(): Promise<void> {
    const rows = this.#o
      .store()
      .readTx((r) => r.prepare("SELECT id FROM imports WHERE state = 'reading' ORDER BY created_at").all());
    for (const { id } of rows) await this.go(String(id));
  }

  /** Reads it, unless that is done or under way. It never throws: what went wrong stands in the report. */
  go(id: string): Promise<void> {
    const there = this.#running.get(id);
    if (there !== undefined) return there;
    const run = this.#read(id)
      .catch((e: unknown) => this.#o.log().error('bots.import', e, { importId: id }))
      .finally(() => this.#running.delete(id));
    this.#running.set(id, run);
    return run;
  }

  async #read(id: string): Promise<void> {
    const row = this.#o
      .store()
      .readTx((r) => r.prepare('SELECT kind, state, source_blob FROM imports WHERE id = ?').get([id]));
    if (row?.['state'] !== 'reading') return;
    const report = (r: JsonObject, state: ImportState): void =>
      this.#o.store().tx((t) => {
        const { value } = this.#o.redactor().redactJson(r, 'store', { thread: null });
        t.prepare('UPDATE imports SET report = ?, state = ? WHERE id = ?').run([
          ...[JSON.stringify(value), state, id],
        ]);
      });
    try {
      const importer = importers.get(row['kind'] as ImportKind);
      if (importer === undefined)
        throw new XinuError('unsupported', 'this version cannot import this any more');
      const kept = JSON.parse(await textOf(this.#o.blobs(), String(row['source_blob']))) as {
        input: JsonObject;
        deviceId: string;
      };
      await importer.start(kept.input, { importId: id, deviceId: kept.deviceId, report });
    } catch (e) {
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
