import type { Labels } from '@xinu/proto';
import type { IdPrefix } from '../ids.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Clock, RedactKind } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { COPY_VERSION, PER_DAY, type PictureNote, type PicturePlace, type PictureState } from './types.ts';

type Reader = Pick<Tx, 'prepare'>;
type Row = Record<string, unknown>;

/** One picture as one space knows it. */
export interface PictureRef {
  id: string;
  space: string;
  /** Only in a conversation that nobody else may look into. */
  threadId: string | null;
  blob: string;
  page: number;
  name: string;
  labels: Labels;
  state: PictureState;
  description: string | null;
  readBy: string | null;
  runId: string | null;
  at: number;
}
const KEPT_READS_MS = 62 * 24 * 60 * 60 * 1000;
/** The words of a file are data, whoever has sent it (rule 21). */
export const asData = (l: Labels): Labels => unionLabels(l, { ...NONE, untrusted: true });

const noteOf = (row: Row): PictureNote => {
  const { width, height, pages, fault } = row;
  const [copy, takenAt] = [row['copy'], row['taken_at']] as (string | null)[];
  return {
    ...{ blob: String(row['blob']), page: Number(row['page']), text: String(row['text']) },
    ...{ confidence: Number(row['confidence']), coverage: Number(row['coverage']) },
    hides: JSON.parse(String(row['hides'])) as RedactKind[],
    ...(typeof copy !== 'string'
      ? {}
      : { copy: { blob: copy, width: Number(width), height: Number(height) } }),
    ...(typeof takenAt !== 'string' ? {} : { takenAt }),
    ...(pages === null ? {} : { pages: Number(pages) }),
    ...(fault === null ? {} : { fault: fault as NonNullable<PictureNote['fault']> }),
  };
};
const refOf = (row: Row): PictureRef => ({
  ...{ id: String(row['id']), space: String(row['space']), threadId: row['thread_id'] as string | null },
  ...{ blob: String(row['blob']), page: Number(row['page']), name: String(row['name']) },
  ...{ labels: JSON.parse(String(row['labels'])) as Labels, state: row['state'] as PictureState },
  ...{ description: row['description'] as string | null, readBy: row['read_by'] as string | null },
  ...{ runId: row['run_id'] as string | null, at: Number(row['created_at']) },
});

/** The conversation that alone may find what it has seen, or null: every one of its space may. */
export function privateTo(r: Reader, threadId: string): string | null {
  const row = r.prepare('SELECT private_to FROM threads WHERE id = ?').get([threadId]);
  return row === undefined || row['private_to'] !== null ? threadId : null;
}

/** The three tables of this module. */
export class PictureRows {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #newId: (p: IdPrefix) => string;
  readonly #blobs: () => Pick<BlobStore, 'addRef' | 'dropRef'>;

  constructor(p: {
    store: () => Store;
    clock: Clock;
    newId: (p: IdPrefix) => string;
    blobs: () => Pick<BlobStore, 'addRef' | 'dropRef'>;
  }) {
    this.#store = p.store;
    this.#clock = p.clock;
    this.#newId = p.newId;
    this.#blobs = p.blobs;
  }

  // -- What the bytes say

  note(blob: string, page = 0): PictureNote | null {
    const row = this.#store().readTx((r) =>
      r
        .prepare('SELECT * FROM blob_notes WHERE blob = ? AND page = ? AND copy_version = ?')
        .get([blob, page, COPY_VERSION]),
    );
    return row === undefined ? null : noteOf(row);
  }
  /** Every page of a PDF that was read, by its number. */
  pages(blob: string): PictureNote[] {
    return this.#store().readTx((r) =>
      r
        .prepare('SELECT * FROM blob_notes WHERE blob = ? AND page > 0 AND copy_version = ? ORDER BY page')
        .all([blob, COPY_VERSION])
        .map(noteOf),
    );
  }
  /** The note whose copy this is. */
  ofCopy(copy: string): PictureNote | null {
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT * FROM blob_notes WHERE copy = ? ORDER BY json_array_length(hides) DESC').get([copy]),
    );
    return row === undefined ? null : noteOf(row);
  }

  /** Keeps a note while its file is still there, with its copy. A picture that was purged meanwhile leaves nothing. */
  keep(n: PictureNote): boolean {
    return this.#store().tx((t) => {
      if (t.prepare('SELECT 1 AS n FROM blobs WHERE sha256 = ?').get([n.blob]) === undefined) return false;
      const before = t
        .prepare(
          'DELETE FROM blob_notes WHERE blob = ? AND page = ? AND copy_version = ? RETURNING copy, taken_at, pages',
        )
        .get([n.blob, n.page, COPY_VERSION]);
      if (n.copy !== undefined) this.#blobs().addRef(t, n.copy.blob);
      if (typeof before?.['copy'] === 'string') this.#blobs().dropRef(t, before['copy']);
      t.prepare(
        `INSERT INTO blob_notes (blob, page, copy_version, copy, width, height, taken_at, pages, text, hides,
           confidence, coverage, fault, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[
          n.blob,
          n.page,
          COPY_VERSION,
          n.copy?.blob ?? null,
          n.copy?.width ?? null,
          n.copy?.height ?? null,
        ],
        ...[n.takenAt === undefined ? null : t.clean(n.takenAt), n.pages ?? null, t.clean(n.text)],
        ...[JSON.stringify(n.hides), n.confidence, n.coverage, n.fault ?? null, this.#clock.now()],
      ]);
      return true;
    });
  }

  // -- What a space knows of it

  /** The reference of this place to a picture. `labels`: what is known of it there, which only grows. */
  refer(p: { blob: string; page?: number; labels: Labels; name?: string }, at: PicturePlace): PictureRef {
    const labels = asData(p.labels);
    return this.#store().tx((t) => {
      const thread = privateTo(t, at.threadId);
      const there = this.#find(t, p, at);
      const name = t.clean(p.name ?? nameIn(t, p.blob, at.threadId));
      if (there === null) {
        const id = this.#newId('pic');
        t.prepare(
          `INSERT INTO picture_refs (id, space, thread_id, blob, page, name, labels, state, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
        ).run([id, at.space, thread, p.blob, p.page ?? 0, name, JSON.stringify(labels), this.#clock.now()]);
      } else
        t.prepare("UPDATE picture_refs SET labels = ?, name = iif(?2 = '', name, ?2) WHERE id = ?3").run([
          ...[JSON.stringify(unionLabels(there.labels, labels)), name, there.id],
        ]);
      const ref = this.#find(t, p, at);
      if (ref === null) throw new Error('the reference that was just written is not there');
      return ref;
    });
  }
  find(p: { blob: string; page?: number }, at: Pick<PicturePlace, 'threadId' | 'space'>): PictureRef | null {
    return this.#store().readTx((r) => this.#find(r, p, at));
  }
  /** As a conversation knows it, by its id alone. */
  findIn(blob: string, threadId: string): PictureRef | null {
    return this.#store().readTx((r) => {
      const row = r.prepare('SELECT space FROM threads WHERE id = ?').get([threadId]);
      return row === undefined ? null : this.#find(r, { blob }, { threadId, space: String(row['space']) });
    });
  }
  /** What models have said of the pages of a PDF there, by the number of the page. */
  pageRefs(blob: string, at: Pick<PicturePlace, 'threadId' | 'space'>): PictureRef[] {
    return this.#store().readTx((r) =>
      r
        .prepare(
          `SELECT * FROM picture_refs WHERE space = ? AND ifnull(thread_id, '') = ? AND blob = ? AND page > 0
           ORDER BY page`,
        )
        .all([at.space, privateTo(r, at.threadId) ?? '', blob])
        .map(refOf),
    );
  }
  #find(
    r: Reader,
    { blob, page = 0 }: { blob: string; page?: number },
    at: Pick<PicturePlace, 'threadId' | 'space'>,
  ): PictureRef | null {
    const row = r
      .prepare(
        "SELECT * FROM picture_refs WHERE space = ? AND ifnull(thread_id, '') = ? AND blob = ? AND page = ?",
      )
      .get([at.space, privateTo(r, at.threadId) ?? '', blob, page]);
    return row === undefined ? null : refOf(row);
  }
  byId(id: string): PictureRef | null {
    const row = this.#store().readTx((r) => r.prepare('SELECT * FROM picture_refs WHERE id = ?').get([id]));
    return row === undefined ? null : refOf(row);
  }
  of(blob: string): PictureRef[] {
    return this.#store().readTx((r) =>
      r.prepare('SELECT * FROM picture_refs WHERE blob = ?').all([blob]).map(refOf),
    );
  }

  /** A description that is there stays until another one takes its place. */
  mark(id: string, o: { state: PictureState; text?: string; readBy?: string; runId?: string }): void {
    this.#store().tx((t) => {
      if (o.text === undefined)
        t.prepare('UPDATE picture_refs SET state = ? WHERE id = ?').run([o.state, id]);
      else
        t.prepare(
          'UPDATE picture_refs SET state = ?, description = ?, read_by = ?, run_id = ? WHERE id = ?',
        ).run([o.state, t.clean(o.text), o.readBy ?? null, o.runId ?? null, id]);
    });
  }

  // -- How often a model has seen one

  /** Those for which the day has room. What this run has counted already is not counted again. */
  claim(
    wanted: readonly { blob: string; page?: number }[],
    at: Pick<PicturePlace, 'space' | 'runId'> & { stepId?: string },
    kind: 'turn' | 'reader' | 'look',
  ): Set<string> {
    return this.#store().tx((t) => {
      const now = this.#clock.now();
      const { from } = dayOf(now, ownerZone(t));
      const row = t
        .prepare('SELECT count(*) AS n FROM picture_reads WHERE space = ? AND created_at >= ?')
        .get([at.space, from]);
      let left = PER_DAY - Number(row?.['n']);
      const had = t.prepare(
        'SELECT 1 AS n FROM picture_reads WHERE run_id = ? AND blob = ? AND page = ? AND kind = ? AND step_id IS ?',
      );
      const granted = new Set<string>();
      for (const { blob, page = 0 } of wanted) {
        const step = at.stepId ?? null;
        if (had.get([at.runId, blob, page, kind, step]) === undefined) {
          if (left <= 0) continue;
          left -= 1;
          t.prepare(
            `INSERT INTO picture_reads (space, run_id, step_id, blob, page, kind, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run([at.space, at.runId, step, blob, page, kind, now]);
        }
        granted.add(page === 0 ? blob : String(page));
      }
      return granted;
    });
  }

  // -- The end of things

  /** Takes away what is known of these, and gives the copies that nothing here needs any more. */
  remove(t: Tx, ids: readonly string[], dropped: (id: string) => void): string[] {
    const copies: string[] = [];
    for (const id of ids) {
      dropped(id);
      const row = t.prepare('DELETE FROM picture_refs WHERE id = ? RETURNING blob').get([id]);
      if (row !== undefined) copies.push(...this.#forget(t, String(row['blob'])));
    }
    return copies;
  }
  /** The note of a picture that somebody else still has is made again when it is asked for. */
  #forget(t: Tx, blob: string): string[] {
    const gone = t.prepare('DELETE FROM blob_notes WHERE blob = ? RETURNING copy').all([blob]);
    const copies = gone.flatMap((r) => (typeof r['copy'] === 'string' ? [r['copy']] : []));
    for (const copy of copies) this.#blobs().dropRef(t, copy);
    return copies;
  }
  /** Lets go of what belongs to a file or a conversation that is gone, and of old counts. */
  tidy(dropped: (t: Tx, id: string) => void): void {
    this.#store().tx((t) => {
      const ids = t
        .prepare(
          `SELECT id FROM picture_refs WHERE blob NOT IN (SELECT sha256 FROM blobs)
             OR (thread_id IS NOT NULL AND thread_id NOT IN (SELECT id FROM threads))`,
        )
        .all()
        .map((r) => String(r['id']));
      this.remove(t, ids, (id) => dropped(t, id));
      const notes = t
        .prepare('SELECT DISTINCT blob FROM blob_notes WHERE blob NOT IN (SELECT sha256 FROM blobs)')
        .all();
      for (const n of notes) this.#forget(t, String(n['blob']));
      t.prepare('DELETE FROM picture_reads WHERE created_at < ?').run([this.#clock.now() - KEPT_READS_MS]);
    });
  }
}

/** The name that the owner's message in this conversation gives a file; empty for one that came another way. */
function nameIn(r: Reader, blob: string, threadId: string): string {
  const row = r
    .prepare(
      `SELECT b.value ->> 'name' AS name FROM messages m, json_each(m.blocks) b
       WHERE m.thread_id = ? AND instr(m.blocks, ?) > 0 AND b.value ->> 'blob' = ? ORDER BY m.id DESC LIMIT 1`,
    )
    .get([threadId, blob, blob]);
  return typeof row?.['name'] === 'string' ? row['name'] : '';
}
