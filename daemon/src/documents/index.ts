import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Reference } from './files.ts';
import type { Entries } from './parse.ts';

/** What this module needs of the search of the memory (L12). An id without a file behind it is never given to it. */
export interface EntryIndex {
  begin(source: { id: string; space: string; labels: Labels; thread?: string; at: number }): string;
  add(version: string, entries: readonly { locator: string; title: string; text: string }[]): void;
  commit(version: string, o: { coverage: 'full' | 'partial' }): void;
  drop(t: Tx, sourceId: string): void;
}
const AT_ONCE = 100;

export interface Read {
  reference: Reference;
  space: string;
  name: string;
  kind: string;
  tag: string;
  labels: Labels;
}
export interface PlaceItem {
  ref: string;
  kind: string;
  at: number;
  preview: string;
}

/** What the purge of the memory (L12) needs of this module. */
export interface FilesPlace {
  name: string;
  ids: readonly string[];
  find: (text: string) => Promise<PlaceItem[]>;
  read: (refs: string[]) => Promise<{ item: PlaceItem; text: string }[]>;
  remove: (refs: string[], tombstoneId: string, digests: string[]) => Promise<void>;
  derived: (refs: string[]) => Promise<{ items: PlaceItem[]; digests: string[] }>;
}

interface DocFilesParts {
  clock: Clock;
  store: () => Store;
  newId: (p: IdPrefix) => string;
  /** Null while no part keeps a search. */
  search: () => EntryIndex | null;
}

/** A reading that is under way: what was purged meanwhile must not come back with its result (rule 14). */
export interface Reading {
  gone: Set<string>;
}
const keyOf = (space: string, { thread = '', place }: Reference): string => `${space} ${thread} ${place}`;

/** The references to documents that bots have read, and their entries for the search (L45, rules 13 and 14). */
export class DocFiles {
  readonly #p: DocFilesParts;
  readonly #readings = new Set<Reading>();

  constructor(p: DocFilesParts) {
    this.#p = p;
  }

  begin(): Reading {
    const reading: Reading = { gone: new Set() };
    this.#readings.add(reading);
    return reading;
  }
  end(reading: Reading): void {
    this.#readings.delete(reading);
  }

  /**
   * Notes that this file was read. Answers its id, and whether entries of these bytes are still to be made; null when
   * the file was purged while it was read.
   */
  note(f: Read, reading: Reading): { id: string; wantsEntries: boolean } | null {
    const { clock, newId, store } = this.#p;
    const { place, thread = null } = f.reference;
    if (reading.gone.has(keyOf(f.space, f.reference))) return null;
    return store().tx((t) => {
      if (!isThere(t, f.reference)) return null;
      const [labels, name] = [JSON.stringify(f.labels), t.clean(f.name)];
      const there = t
        .prepare(
          `SELECT id, indexed_tag, labels FROM doc_files WHERE space = ? AND ifnull(thread_id, '') = ? AND place = ?`,
        )
        .get([f.space, thread ?? '', place]);
      const id = there === undefined ? newId('dfl') : String(there['id']);
      if (there === undefined)
        t.prepare(
          `INSERT INTO doc_files (id, space, thread_id, kind, place, name, tag, labels, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run([id, f.space, thread, f.kind, place, name, f.tag, labels, clock.now()]);
      else
        // One that was asked for by its digest alone keeps the name it came with.
        t.prepare(
          'UPDATE doc_files SET kind = ?, name = coalesce(?, name), tag = ?, labels = ? WHERE id = ?',
        ).run([...[f.kind, f.name === f.tag ? null : name, f.tag, labels, id]]);
      const isIndexed = there?.['indexed_tag'] === f.tag && there['labels'] === labels;
      return { id, wantsEntries: !isIndexed && this.#p.search() !== null && mayIndex(t, f.reference) };
    });
  }

  /** Whether entries of these bytes are missing, before they are read. */
  lacks(space: string, reference: Reference, tag: string): boolean {
    if (this.#p.search() === null) return false;
    return this.#p.store().readTx((r) => {
      const row = r
        .prepare(
          `SELECT indexed_tag FROM doc_files WHERE space = ? AND ifnull(thread_id, '') = ? AND place = ?`,
        )
        .get([space, reference.thread ?? '', reference.place]);
      return row?.['indexed_tag'] !== tag && isThere(r, reference) && mayIndex(r, reference);
    });
  }

  /** More is known of these bytes than when their entries were made. Gives the name of the kept file, where it is one. */
  outdate(tag: string): string | null {
    return this.#p.store().tx((t) => {
      t.prepare('UPDATE doc_files SET indexed_tag = NULL WHERE tag = ?').run([tag]);
      const row = t.prepare('SELECT name FROM doc_files WHERE place = ? LIMIT 1').get([`blob:${tag}`]);
      return row === undefined ? null : String(row['name']);
    });
  }

  /** The new entries take the place of the old ones at once, and only while the reference is still there. */
  give(id: string, f: Read, { entries, isWhole }: Entries): void {
    const { clock, store } = this.#p;
    const search = this.#p.search();
    if (search === null || !this.#has(id, f)) return;
    const { reference, space, labels } = f;
    const version = search.begin({
      ...{ id, space, labels, at: clock.now() },
      ...(reference.thread === undefined ? {} : { thread: reference.thread }),
    });
    for (let i = 0; i < entries.length; i += AT_ONCE)
      search.add(
        version,
        entries.slice(i, i + AT_ONCE).map((e) => ({ locator: e.at, title: e.title, text: e.text })),
      );
    // Nothing gets a turn between this look and the change.
    if (!this.#has(id, f)) return store().tx((t) => search.drop(t, id));
    search.commit(version, { coverage: isWhole ? 'full' : 'partial' });
    store().tx((t) => t.prepare('UPDATE doc_files SET indexed_tag = ? WHERE id = ?').run([f.tag, id]));
  }

  isKept(id: string): boolean {
    return this.#p
      .store()
      .readTx((r) => r.prepare('SELECT 1 AS n FROM doc_files WHERE id = ?').get([id]) !== undefined);
  }
  #has(id: string, f: Read): boolean {
    return this.#p.store().readTx((r) => {
      const row = r.prepare('SELECT tag FROM doc_files WHERE id = ?').get([id]);
      return row?.['tag'] === f.tag && mayIndex(r, f.reference);
    });
  }

  remove(t: Tx, ids: readonly string[]): void {
    const search = this.#p.search();
    for (const id of ids) {
      search?.drop(t, id);
      const row = t.prepare('DELETE FROM doc_files WHERE id = ? RETURNING space, thread_id, place').get([id]);
      if (row === undefined) continue;
      const {
        space,
        thread_id: thread,
        place,
      } = row as { space: string; thread_id: string | null; place: string };
      const key = keyOf(space, { place, ...(thread === null ? {} : { thread }) });
      for (const reading of this.#readings) reading.gone.add(key);
    }
  }

  /** Lets go of what nobody may read any more: a file that is gone from the store, and a folder that was closed. */
  tidy(): void {
    this.#p.store().tx((t) => {
      const gone = t
        .prepare(
          `SELECT id FROM doc_files WHERE
             (place GLOB 'blob:*' AND substr(place, 6) NOT IN (SELECT sha256 FROM blobs))
             OR (place GLOB 'folder:*' AND substr(place, 8, 30) NOT IN (SELECT id FROM folders WHERE revoked_at IS NULL))
             OR (thread_id IS NOT NULL AND thread_id NOT IN (SELECT id FROM threads))`,
        )
        .all();
      this.remove(
        t,
        gone.map((row) => String(row['id'])),
      );
    });
  }

  /** As a place of the purge (L12, `PurgePlace`). The entries themselves are rows of the search and go with it. */
  purgePlace(): FilesPlace {
    const { store } = this.#p;
    const rows = (sql: string, ...args: string[]) => store().readTx((r) => r.prepare(sql).all(args));
    const itemOf = (row: Record<string, unknown>): PlaceItem => ({
      ...{ ref: String(row['id']), kind: 'document', at: Number(row['created_at']) },
      preview: String(row['name']).slice(0, 120),
    });
    const OF_IDS = 'SELECT * FROM doc_files WHERE id IN (SELECT value FROM json_each(?))';
    return {
      ...{ name: 'doc_files.place doc_files.name', ids: ['dfl_'] },
      find: (text) =>
        Promise.resolve(
          rows('SELECT * FROM doc_files')
            .filter((row) =>
              `${String(row['name'])}\n${String(row['place'])}`.toLowerCase().includes(text.toLowerCase()),
            )
            .map(itemOf),
        ),
      read: (refs) =>
        Promise.resolve(
          rows(OF_IDS, JSON.stringify(refs)).map((row) => ({
            ...{ item: itemOf(row), text: `${String(row['name'])}\n${String(row['place'])}` },
          })),
        ),
      remove: (refs) => {
        store().tx((t) =>
          this.remove(
            t,
            t
              .prepare(OF_IDS)
              .all([JSON.stringify(refs)])
              .map((row) => String(row['id'])),
          ),
        );
        return Promise.resolve();
      },
      // The files that came with these messages.
      derived: (refs) =>
        Promise.resolve({
          items: rows(
            `SELECT d.* FROM doc_files d WHERE d.thread_id IN (SELECT value FROM json_each(?1)) OR d.place IN (
               SELECT 'blob:' || (b.value ->> 'blob') FROM messages m, json_each(m.blocks) b
               WHERE m.id IN (SELECT value FROM json_each(?1)) AND b.value ->> 'type' = 'attachment')`,
            JSON.stringify(refs),
          ).map(itemOf),
          digests: [],
        }),
    };
  }
}

/** The store still has it, when it is kept there. */
function isThere(r: Reader, { place }: Reference): boolean {
  if (!place.startsWith('blob:')) return true;
  return r.prepare('SELECT 1 AS n FROM blobs WHERE sha256 = ?').get([place.slice(5)]) !== undefined;
}

/** A folder gives entries unless what the owner signed for it says no. */
function mayIndex(r: Reader, { folder }: Reference): boolean {
  if (folder === undefined) return true;
  const row = r.prepare('SELECT body, revoked_at FROM folders WHERE id = ?').get([folder]);
  if (row === undefined || row['revoked_at'] !== null) return false;
  return (JSON.parse(String(row['body'])) as { index?: unknown }).index !== false;
}
