import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { IdPrefix } from '../ids.ts';
import { finderOf } from '../memory/purge/texts.ts';
import type { Clock, PlaceItem, PurgePlace } from '../ports.ts';
import { isKnownIn } from '../store/file-records.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Reference } from './files.ts';
import type { Entries } from './parse.ts';
import { FILES_THAT_GO, stillSaid } from './purge.ts';

/** What this module needs of the search of the memory (L12). An id without a file behind it is never given to it. */
export interface EntryIndex {
  begin(source: { id: string; space: string; labels: Labels; thread?: string; at: number }): string;
  add(version: string, entries: readonly { locator: string; title: string; text: string }[]): void;
  commit(version: string, o: { coverage: 'full' | 'partial' }): void;
  drop(t: Tx, sourceId: string): void;
  /** Its entries are still there. The search lets go of those used longest ago when it has too many. */
  has(sourceId: string): boolean;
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
  /** The message that the file came with. A file that no message has any more is not noted: it was forgotten. */
  message?: string;
}
/**
 * As what kind a row names a file. An export of a bank is a table that was written as a text, and there is no name of its
 * own for it here. What it is, is read off its bytes each time and never off this.
 */
const rowKind = (kind: string): string => (kind === 'ofx' ? 'csv' : kind);
const keyOf = (space: string, { thread = '', place }: Reference): string => `${space} ${thread} ${place}`;

/** The references to documents that bots have read, and their entries for the search (L45, rules 13 and 14). */
export class DocFiles {
  readonly #p: DocFilesParts;
  readonly #readings = new Set<Reading>();

  constructor(p: DocFilesParts) {
    this.#p = p;
  }

  begin(message?: string): Reading {
    const reading: Reading = { gone: new Set(), ...(message === undefined ? {} : { message }) };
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
      if (!isThere(t, f.space, f.reference) || !isSaid(t, f.space, f.reference, reading.message)) return null;
      const [labels, name] = [JSON.stringify(f.labels), t.clean(f.name, thread)];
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
        ).run([id, f.space, thread, rowKind(f.kind), place, name, f.tag, labels, clock.now()]);
      else
        // One that was asked for by its digest alone keeps the name it came with.
        t.prepare(
          'UPDATE doc_files SET kind = ?, name = coalesce(?, name), tag = ?, labels = ? WHERE id = ?',
        ).run([...[rowKind(f.kind), f.name === f.tag ? null : name, f.tag, labels, id]]);
      return {
        id,
        wantsEntries:
          !this.#isIndexed(there, f.tag, labels) && this.#p.search() !== null && mayIndex(t, f.reference),
      };
    });
  }

  /** The search still has the entries of these bytes, with these labels when they are given. */
  #isIndexed(row: Record<string, unknown> | undefined, tag: string, labels?: string): boolean {
    if (row?.['indexed_tag'] !== tag || (labels !== undefined && row['labels'] !== labels)) return false;
    return this.#p.search()?.has(String(row['id'])) === true;
  }

  /** Whether entries of these bytes are missing, before they are read. */
  lacks(space: string, reference: Reference, tag: string, message?: string): boolean {
    if (this.#p.search() === null) return false;
    return this.#p.store().readTx((r) => {
      const row = r
        .prepare(
          `SELECT id, indexed_tag FROM doc_files WHERE space = ? AND ifnull(thread_id, '') = ? AND place = ?`,
        )
        .get([space, reference.thread ?? '', reference.place]);
      if (this.#isIndexed(row, tag) || !isThere(r, space, reference) || !mayIndex(r, reference)) return false;
      return isSaid(r, space, reference, message);
    });
  }

  /**
   * More is known of these bytes than when their entries were made. Gives the kept file, where it is one, as this
   * conversation knows it: the same bytes can have another name in a private one, or in another space.
   */
  outdate(tag: string, at: { space: string; threadId: string }): { id: string; name: string } | null {
    const place = `blob:${tag}`;
    return this.#p.store().tx((t) => {
      t.prepare('UPDATE doc_files SET indexed_tag = NULL WHERE tag = ?').run([tag]);
      const row = t
        .prepare(
          `SELECT f.id, f.name, f.thread_id FROM doc_files f JOIN threads t ON t.id = ?
           WHERE f.place = ? AND f.space = ? AND ifnull(f.thread_id, '') = iif(t.private_to IS NULL, '', t.id)`,
        )
        .get([at.threadId, place, at.space]);
      if (row === undefined) return null;
      // Its space may have let the file go while the pages were read. Then nobody makes entries of it.
      const thread = row['thread_id'] === null ? {} : { thread: String(row['thread_id']) };
      if (!isThere(t, at.space, { place, ...thread })) return null;
      return { id: String(row['id']), name: String(row['name']) };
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

  /** Lets go of what nobody there may read any more: a file that its space let go, and a folder that was closed. */
  tidy(): void {
    this.#p.store().tx((t) => {
      const gone = t
        .prepare(
          `SELECT id FROM doc_files WHERE
             (place GLOB 'blob:*' AND NOT ${isKnownIn('substr(place, 6)', 'doc_files.space', 'doc_files.thread_id')})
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
  purgePlace(): PurgePlace {
    const { store } = this.#p;
    const rows = (sql: string, ...args: string[]) => store().readTx((r) => r.prepare(sql).all(args));
    const wordsOf = (row: Record<string, unknown>): string =>
      `${String(row['name'])}\n${String(row['place'])}`;
    const itemOf = (row: Record<string, unknown>): PlaceItem => ({
      ...{ ref: String(row['id']), kind: 'document', at: Number(row['created_at']) },
      preview: String(row['name']).slice(0, 120),
    });
    const OF_IDS = 'SELECT * FROM doc_files WHERE id IN (SELECT value FROM json_each(?))';
    return {
      ...{ name: 'doc_files.place doc_files.name', ids: ['dfl_'] },
      // Whole words, and none that is too short to say what it means: as in the places of the memory.
      find: (text) => {
        const find = finderOf([text]);
        return Promise.resolve(
          rows('SELECT * FROM doc_files')
            .filter((row) => find(wordsOf(row)) !== null)
            .map(itemOf),
        );
      },
      read: (refs) =>
        Promise.resolve(
          rows(OF_IDS, JSON.stringify(refs)).map((row) => ({
            ...{ item: itemOf(row), text: wordsOf(row) },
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
      derived: (refs) =>
        Promise.resolve({
          items: rows(`SELECT * FROM doc_files WHERE id IN (${FILES_THAT_GO})`, JSON.stringify(refs)).map(
            itemOf,
          ),
          digests: [],
        }),
    };
  }
}

/** Its space still has it, when it is kept in the store. That another one has the same bytes counts for nothing. */
function isThere(r: Reader, space: string, { place, thread }: Reference): boolean {
  if (!place.startsWith('blob:')) return true;
  const known = r
    .prepare(`SELECT ${isKnownIn('?1', '?2', '?3')} AS n`)
    .get([place.slice(5), space, thread ?? null]);
  return known?.['n'] === 1;
}

/**
 * Whether a file that came with a message is still said where it came: by that message, or by another one there. The same
 * bytes in another space or conversation keep the blob, and are no reason to read this one for the search.
 */
function isSaid(r: Reader, space: string, { place, thread = '' }: Reference, message?: string): boolean {
  if (message === undefined) return true;
  const said = (which: string, ...more: string[]): boolean =>
    r.prepare(stillSaid(which)).get([place.slice(5), space, thread, ...more]) !== undefined;
  return said('m.id = ?4', message) || said('instr(m.blocks, ?1) > 0');
}

/** A folder gives entries unless what the owner signed for it says no. */
export function mayIndex(r: Reader, { folder }: Pick<Reference, 'folder'>): boolean {
  if (folder === undefined) return true;
  const row = r.prepare('SELECT body, revoked_at FROM folders WHERE id = ?').get([folder]);
  if (row === undefined || row['revoked_at'] !== null) return false;
  return (JSON.parse(String(row['body'])) as { index?: unknown }).index !== false;
}
