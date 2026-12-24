import { extname } from 'node:path';
import type { Json, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import type { FilesPlace, PlaceItem } from './index.ts';

export type EditKind = 'in_place' | 'copy' | 'new';
export type EditState = 'staged' | 'settled' | 'conflict' | 'overwritten' | 'undone';
export interface Edit {
  threadId: string;
  runId: string;
  /** The action that it belongs to, for an effect outside. */
  actionId: string | null;
  kind: EditKind;
  /** The real path of what is written. */
  path: string;
  beforeTag: string | null;
  afterTag: string;
  /** Lines for the owner, with what stood there. */
  diff: Json[];
  labels: Labels;
  ownFlag: boolean;
}
export interface EditRow extends Edit {
  id: string;
  state: EditState;
  earlier: string | null;
}

const DAY_MS = 24 * 60 * 60_000;
/** As long as the keeper of earlier versions promises (L42a). */
const KEPT_DAYS = 30;

const rowOf = (r: Record<string, unknown>): EditRow => ({
  ...{ id: String(r['id']), threadId: String(r['thread_id']), runId: String(r['run_id']) },
  ...{ actionId: r['action_id'] as string | null, kind: r['kind'] as EditKind, path: String(r['path']) },
  ...{ beforeTag: r['before_tag'] as string | null, afterTag: String(r['after_tag']) },
  ...{ diff: JSON.parse(String(r['diff'])) as Json[], labels: JSON.parse(String(r['labels'])) as Labels },
  ...{ ownFlag: r['own_flag'] === 1, state: r['state'] as EditState },
  earlier: r['earlier'] as string | null,
});

export interface JournalParts {
  clock: Clock;
  store: () => Store;
  blobs: () => BlobStore;
  newId: (p: IdPrefix) => string;
}

/** What bots have changed in documents, written down before it is done (L45, rule 22). */
export class EditJournal {
  readonly #p: JournalParts;
  /** Edits that are being written now. Nobody else judges them. */
  readonly #busy = new Set<string>();

  constructor(p: JournalParts) {
    this.#p = p;
  }

  /** `old`: the bytes that this replaces in a workspace. For a folder of the owner the keeper has them. */
  stage(e: Edit, old: Uint8Array | null): string {
    const { clock, store, blobs, newId } = this.#p;
    const id = newId('dce');
    store().tx((t) => {
      const earlier =
        old === null
          ? null
          : blobs().putIn(t, old, {
              ...{ mediaType: 'application/octet-stream', origin: 'untrusted', labels: e.labels },
            }).sha256;
      if (earlier !== null) blobs().addRef(t, earlier);
      const now = clock.now();
      t.prepare(
        `INSERT INTO doc_edits (id, thread_id, run_id, action_id, kind, path, before_tag, after_tag, diff, labels,
           own_flag, state, earlier, not_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', ?, ?, ?)`,
      ).run([
        ...[id, e.threadId, e.runId, e.actionId, e.kind, e.path, e.beforeTag, e.afterTag],
        ...[JSON.stringify(e.diff), JSON.stringify(e.labels), e.ownFlag ? 1 : 0, earlier],
        ...[now + KEPT_DAYS * DAY_MS, now],
      ]);
    });
    this.#busy.add(id);
    return id;
  }

  /** The edit goes to a copy, as the file itself was changed by somebody else. */
  turnsToCopy(id: string, path: string): void {
    this.#p.store().tx((t) => {
      this.#letGo(t, id);
      t.prepare("UPDATE doc_edits SET kind = 'copy', path = ? WHERE id = ?").run([path, id]);
    });
  }

  end(id: string, state: Exclude<EditState, 'staged'>): void {
    this.#p.store().tx((t) => t.prepare('UPDATE doc_edits SET state = ? WHERE id = ?').run([state, id]));
    this.#busy.delete(id);
  }

  /** Written, and nobody can see it now: `tidy` looks again. */
  letGo(id: string): void {
    this.#busy.delete(id);
  }

  /** One that another edit has taken back. */
  undone(id: string, by: string): void {
    this.#p
      .store()
      .tx((t) =>
        t.prepare("UPDATE doc_edits SET state = 'undone', undone_by = ? WHERE id = ?").run([by, id]),
      );
  }

  /** What the file says of an edit whose end nobody has seen. `digestAt`: null for nothing, undefined for unknown. */
  async settle(id: string, digestAt: (row: EditRow) => Promise<string | null | undefined>): Promise<boolean> {
    const row = this.#one('id = ?', id);
    if (row?.state !== 'staged') return row !== null;
    const now = await digestAt(row);
    this.#busy.delete(id);
    if (now === row.afterTag) this.end(id, 'settled');
    // Not one byte of it was written, or a later save stands there; both ways nothing of it can be undone.
    else if (now !== undefined) this.#p.store().tx((t) => this.#remove(t, [id]));
    return now === row.afterTag;
  }

  read(id: string, threadId: string): EditRow | null {
    const row = this.#one('id = ?', id);
    return row?.threadId === threadId ? row : null;
  }
  ofAction(actionId: string): EditRow | null {
    return this.#one('action_id = ?', actionId);
  }
  /** Whether the flag for a full calculation in the file with this digest is ours alone (rule 9). */
  isOurFlag(tag: string): boolean {
    return this.#one('after_tag = ?', tag)?.ownFlag === true;
  }
  /** Whether a bot made this file, as a copy or anew, and nobody else has saved it since. */
  isOurs(path: string, tag: string): boolean {
    const row = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT 1 FROM doc_edits WHERE after_tag = ? AND path = ?
             AND EXISTS (SELECT 1 FROM doc_edits made WHERE made.path = doc_edits.path AND made.kind <> 'in_place')`,
        )
        .get([tag, path]),
    );
    return row !== undefined;
  }
  /** Whether this conversation has had another copy of a file of this kind. */
  hasCopyLike(path: string, threadId: string, but: string): boolean {
    const kind = extname(path).toLowerCase();
    const paths = this.#p
      .store()
      .readTx((r) =>
        r
          .prepare("SELECT path FROM doc_edits WHERE thread_id = ? AND kind = 'copy' AND id <> ?")
          .all([threadId, but]),
      );
    return paths.some((row) => extname(String(row['path'])).toLowerCase() === kind);
  }
  #one(where: string, value: string): EditRow | null {
    const row = this.#p
      .store()
      .readTx((r) =>
        r.prepare(`SELECT * FROM doc_edits WHERE ${where} ORDER BY created_at DESC, id DESC`).get([value]),
      );
    return row === undefined ? null : rowOf(row);
  }

  /**
   * Edits that a stop has left open, and what is older than anybody was promised: of such an edit only ids, digests and
   * days stay.
   */
  async tidy(digestAt: (row: EditRow) => Promise<string | null | undefined>): Promise<void> {
    const { clock, store } = this.#p;
    const open = store().readTx((r) => r.prepare("SELECT * FROM doc_edits WHERE state = 'staged'").all());
    for (const { id } of open.map(rowOf)) if (!this.#busy.has(id)) await this.settle(id, digestAt);
    store().tx((t) => {
      const old = t
        .prepare("SELECT id FROM doc_edits WHERE not_after <= ? AND path <> ''")
        .all([clock.now()]);
      for (const { id } of old as { id: string }[]) {
        this.#letGo(t, id);
        t.prepare("UPDATE doc_edits SET diff = '[]', path = '', labels = '{}' WHERE id = ?").run([id]);
      }
      const gone = t
        .prepare('SELECT id FROM doc_edits WHERE thread_id NOT IN (SELECT id FROM threads)')
        .all() as { id: string }[];
      this.#remove(
        t,
        gone.map((r) => r.id),
      );
    });
  }

  #letGo(t: Tx, id: string): void {
    const blob = t.prepare('SELECT earlier FROM doc_edits WHERE id = ?').get([id])?.['earlier'];
    if (typeof blob === 'string') this.#p.blobs().dropRef(t, blob);
    t.prepare('UPDATE doc_edits SET earlier = NULL WHERE id = ?').run([id]);
  }
  #remove(t: Tx, ids: readonly string[]): void {
    for (const id of ids) {
      this.#letGo(t, id);
      t.prepare('DELETE FROM doc_edits WHERE id = ?').run([id]);
    }
  }

  /** As a place of the purge (L12): the diffs name what stood in the files of the owner. */
  purgePlace(): FilesPlace {
    const { store } = this.#p;
    const rows = (of: (r: Reader) => Record<string, unknown>[]): Record<string, unknown>[] =>
      store().readTx(of);
    const textOf = (row: Record<string, unknown>): string => `${String(row['path'])}\n${String(row['diff'])}`;
    const itemOf = (row: Record<string, unknown>): PlaceItem => ({
      ...{ ref: String(row['id']), kind: 'document', at: Number(row['created_at']) },
      preview: String(row['path']).split('/').at(-1)?.slice(0, 120) ?? '',
    });
    const OF_IDS = 'SELECT * FROM doc_edits WHERE id IN (SELECT value FROM json_each(?))';
    return {
      ...{ name: 'doc_edits.path doc_edits.diff doc_edits.earlier', ids: ['dce_'] },
      find: (text) =>
        Promise.resolve(
          rows((r) => r.prepare('SELECT * FROM doc_edits').all())
            .filter((row) => textOf(row).toLowerCase().includes(text.toLowerCase()))
            .map(itemOf),
        ),
      read: (refs) =>
        Promise.resolve(
          rows((r) => r.prepare(OF_IDS).all([JSON.stringify(refs)])).map((row) => ({
            ...{ item: itemOf(row), text: textOf(row) },
          })),
        ),
      remove: (refs) => {
        store().tx((t) => this.#remove(t, refs));
        return Promise.resolve();
      },
      derived: (refs) =>
        Promise.resolve({
          items: rows((r) =>
            r
              .prepare('SELECT * FROM doc_edits WHERE thread_id IN (SELECT value FROM json_each(?))')
              .all([JSON.stringify(refs)]),
          ).map(itemOf),
          digests: [],
        }),
    };
  }
}
