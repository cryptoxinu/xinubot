import type { EntryIndex, FilesPlace, PlaceItem } from '../documents/index.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { asData, type PictureRef, type PictureRows } from './rows.ts';

const PREVIEW = 120;

/** What the search of the memory (L12) knows of pictures: one entry for each, with its words and what it shows (rule 20). */
export class PictureIndex {
  readonly #p: {
    clock: Clock;
    store: () => Store;
    rows: PictureRows;
    /** Null while no part keeps a search. */
    search: () => EntryIndex | null;
  };

  constructor(p: { clock: Clock; store: () => Store; rows: PictureRows; search: () => EntryIndex | null }) {
    this.#p = p;
  }

  /** The new entry takes the place of the old one at once. A picture with nothing to find has none. */
  give(id: string): void {
    const { rows, search } = this.#p;
    const index = search();
    const ref = rows.byId(id);
    if (index === null || ref === null) return;
    const text = [ref.description ?? '', rows.note(ref.blob, ref.page)?.text ?? '']
      .filter((s) => s !== '')
      .join('\n\n');
    if (text === '' && ref.name === '') return;
    const version = index.begin({
      ...{ id, space: ref.space, labels: asData(ref.labels), at: ref.at },
      ...(ref.threadId === null ? {} : { thread: ref.threadId }),
    });
    index.add(version, [{ locator: ref.page === 0 ? 'picture' : `page ${ref.page}`, title: ref.name, text }]);
    index.commit(version, { coverage: 'full' });
  }
  drop(t: Tx, id: string): void {
    this.#p.search()?.drop(t, id);
  }

  /** As a place of the purge (L12, `PurgePlace`): the references, the notes, and the copies behind them (rule 29). */
  purgePlace(): FilesPlace {
    const { rows, store } = this.#p;
    const all = (sql: string, ...args: string[]): Record<string, unknown>[] =>
      store().readTx((r) => r.prepare(sql).all(args));
    const wordsOf = (ref: PictureRef): string =>
      [ref.name, ref.description ?? '', rows.note(ref.blob, ref.page)?.text ?? ''].join('\n');
    const itemOf = (ref: PictureRef): PlaceItem => ({
      ...{ ref: ref.id, kind: 'picture', at: ref.at, preview: wordsOf(ref).trim().slice(0, PREVIEW) },
    });
    const refs = (ids: readonly string[]): PictureRef[] =>
      ids.flatMap((id) => {
        const ref = rows.byId(id);
        return ref === null ? [] : [ref];
      });
    const idsOf = (found: Record<string, unknown>[]): string[] => found.map((row) => String(row['id']));
    return {
      ...{ name: 'picture_refs.name picture_refs.description blob_notes.text', ids: ['pic_'] },
      find: (text) =>
        Promise.resolve(
          refs(idsOf(all('SELECT id FROM picture_refs')))
            .filter((ref) => wordsOf(ref).toLowerCase().includes(text.toLowerCase()))
            .map(itemOf),
        ),
      read: (ids) => Promise.resolve(refs(ids).map((ref) => ({ item: itemOf(ref), text: wordsOf(ref) }))),
      remove: (ids) => {
        store().tx((t) => rows.remove(t, ids, (id) => this.drop(t, id)));
        return Promise.resolve();
      },
      // The pictures that came with these messages, and all of these conversations.
      derived: (ids) => {
        const found = refs(
          idsOf(
            all(
              `SELECT p.id FROM picture_refs p WHERE p.thread_id IN (SELECT value FROM json_each(?1)) OR p.blob IN (
                 SELECT b.value ->> 'blob' FROM messages m, json_each(m.blocks) b
                 WHERE m.id IN (SELECT value FROM json_each(?1)) AND b.value ->> 'type' = 'attachment')`,
              JSON.stringify(ids),
            ),
          ),
        );
        const copies = found.flatMap((ref) => {
          const copy = rows.note(ref.blob, ref.page)?.copy;
          return copy === undefined ? [] : [copy.blob];
        });
        return Promise.resolve({ items: found.map(itemOf), digests: [...new Set(copies)] });
      },
    };
  }
}
