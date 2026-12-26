import type { Labels } from '@xinu/proto';
import { type EntryIndex, mayIndex } from '../documents/index.ts';
import { finderOf } from '../memory/purge/texts.ts';
import type { Clock, PlaceItem, PurgePlace } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { asData, type PictureRef, type PictureRows } from './rows.ts';

export type PicturePlace = PurgePlace & Required<Pick<PurgePlace, 'ids' | 'read' | 'derived'>>;

const PREVIEW = 120;
/** The search takes 2,000 characters in one entry, the title among them, and drops a longer one. */
const TITLE = 200;
const PART = 1_800;
const AT_ONCE = 100;

/** Pieces that end where a line does, or a word. */
function partsOf(text: string): string[] {
  const parts: string[] = [];
  for (let rest = text; ;) {
    if (rest.length <= PART) return [...parts, rest];
    const head = rest.slice(0, PART);
    const at = [head.lastIndexOf('\n'), head.lastIndexOf(' ')].find((n) => n > PART / 2) ?? PART;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
}

const FOLDER = 'folder:';
/** Something of it comes from a folder that the owner has closed, or has signed to stay out of the search. */
const staysOut = (r: Pick<Tx, 'prepare'>, { privateSources }: Labels): boolean =>
  privateSources.some((s) => s.startsWith(FOLDER) && !mayIndex(r, { folder: s.slice(FOLDER.length) }));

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
    const { rows, search, store } = this.#p;
    const index = search();
    const ref = rows.byId(id);
    if (index === null || ref === null) return;
    if (store().readTx((r) => staysOut(r, ref.labels))) return store().tx((t) => this.drop(t, id));
    const note = rows.note(ref.blob, ref.page);
    // The words of a scan are entries of its pages, or of the document that it is.
    if (note === null && ref.page === 0 && rows.pages(ref.blob).length > 0) return;
    const text = [ref.description ?? '', note?.careful === true ? note.text : '']
      .filter((s) => s !== '')
      .join('\n\n');
    if (text === '' && ref.name === '') return;
    const version = index.begin({
      ...{ id, space: ref.space, labels: asData(ref.labels), at: ref.at },
      ...(ref.threadId === null ? {} : { thread: ref.threadId }),
    });
    const where = ref.page === 0 ? 'picture' : `page ${ref.page}`;
    const title = ref.name.slice(0, TITLE);
    const parts = partsOf(text).map((part, i) => ({
      ...{ locator: i === 0 ? where : `${where}, part ${i + 1}`, title, text: part },
    }));
    for (let i = 0; i < parts.length; i += AT_ONCE) index.add(version, parts.slice(i, i + AT_ONCE));
    index.commit(version, { coverage: 'full' });
  }
  drop(t: Tx, id: string): void {
    this.#p.search()?.drop(t, id);
  }

  /** Takes the entries back of what may no longer be found, since a folder was closed or signed anew. */
  tidy(): void {
    const index = this.#p.search();
    if (index === null) return;
    this.#p.store().tx((t) => {
      const rows = t.prepare('SELECT id, labels FROM picture_refs WHERE instr(labels, ?) > 0').all([FOLDER]);
      for (const { id, labels } of rows as { id: string; labels: string }[])
        if (index.has(id) && staysOut(t, JSON.parse(labels) as Labels)) index.drop(t, id);
    });
  }

  /** As a place of the purge (L12, `PurgePlace`): the references, the notes, and the copies behind them (rule 29). */
  purgePlace(): PicturePlace {
    const { rows, store } = this.#p;
    const all = (sql: string, ...args: string[]): Record<string, unknown>[] =>
      store().readTx((r) => r.prepare(sql).all(args));
    // What is known of a file stands for its pages too, of which each has words of its own.
    const wordsOf = (ref: PictureRef): string =>
      [
        ...[ref.name, ref.description ?? '', rows.note(ref.blob, ref.page)?.text ?? ''],
        ...(ref.page === 0 ? rows.pages(ref.blob).map((n) => n.text) : []),
      ].join('\n');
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
      ...{
        name: 'picture_refs.name picture_refs.description blob_notes.text blob_notes.taken_at',
        ids: ['pic_'],
      },
      // Whole words, and none that is too short to mean something, as the memory looks through its own places.
      find: (text) => {
        const at = finderOf([text]);
        const known = refs(idsOf(all('SELECT id FROM picture_refs')));
        return Promise.resolve(known.filter((ref) => at(wordsOf(ref)) !== null).map(itemOf));
      },
      read: (ids) => Promise.resolve(refs(ids).map((ref) => ({ item: itemOf(ref), text: wordsOf(ref) }))),
      remove: (ids) => {
        store().tx((t) => rows.remove(t, ids, (id) => this.drop(t, id)));
        return Promise.resolve();
      },
      // The pictures that came with these messages, as their own conversation knows them, and all of these conversations.
      // One that another message there still has stays. Their words and copies go with the last that knows them.
      derived: (ids) => {
        const gone = JSON.stringify(ids);
        const GONE = '(SELECT value FROM json_each(?1))';
        const went = all(
          `SELECT DISTINCT p.id, p.blob, p.space, ifnull(p.thread_id, '') AS own
           FROM messages m JOIN threads t ON t.id = m.thread_id, json_each(m.blocks) b
             JOIN picture_refs p ON p.blob = b.value ->> 'blob' AND p.space = t.space
               AND ifnull(p.thread_id, '') = iif(t.private_to IS NULL, '', t.id)
           WHERE m.id IN ${GONE}`,
          gone,
        );
        const isElsewhere = (row: Record<string, unknown>): boolean =>
          all(
            `SELECT 1 AS n FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE instr(m.blocks, ?2) > 0 AND t.space = ?3 AND iif(t.private_to IS NULL, '', t.id) = ?4
               AND m.id NOT IN ${GONE} AND t.id NOT IN ${GONE} LIMIT 1`,
            ...[gone, String(row['blob']), String(row['space']), String(row['own'])],
          ).length > 0;
        const found = refs([
          ...new Set([
            ...idsOf(went.filter((row) => !isElsewhere(row))),
            ...idsOf(all(`SELECT id FROM picture_refs WHERE thread_id IN ${GONE}`, gone)),
          ]),
        ]);
        return Promise.resolve({ items: found.map(itemOf), digests: [] });
      },
    };
  }
}
