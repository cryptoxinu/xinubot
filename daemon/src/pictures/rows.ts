import type { Labels } from '@xinu/proto';
import type { IdPrefix } from '../ids.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Clock, RedactKind } from '../ports.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
import { forkOf } from '../store/forks.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { threadOfRun } from '../store/talks.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { UNNAME_READS } from './purge.ts';
import { JUDGE_VERSION, type Judged } from './secrets.ts';
import { warnOfSecrets } from './warning.ts';
import { COPY_VERSION, PER_DAY, type PictureNote, type PicturePlace, type PictureState } from './types.ts';

type Reader = Pick<Tx, 'prepare'>;
type Row = Record<string, unknown>;
type Blobs = Pick<BlobStore, 'addRef' | 'dropRef' | 'erase'>;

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

const written = (row: Row): PictureNote => {
  const { width, height, pages, fault } = row;
  const [copy, takenAt] = [row['copy'], row['taken_at']] as (string | null)[];
  return {
    ...{ blob: String(row['blob']), page: Number(row['page']), text: String(row['text']) },
    ...{ confidence: Number(row['confidence']), coverage: Number(row['coverage']) },
    careful: row['careful'] === 1,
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
  readonly #blobs: () => Blobs;
  readonly #judge: (text: string) => Judged;

  constructor(p: {
    store: () => Store;
    clock: Clock;
    newId: (p: IdPrefix) => string;
    blobs: () => Blobs;
    /** Finds secrets in words of a picture. */
    judge: (text: string) => Judged;
  }) {
    this.#store = p.store;
    this.#clock = p.clock;
    this.#newId = p.newId;
    this.#blobs = p.blobs;
    this.#judge = p.judge;
  }

  // -- What the bytes say

  /** As the check of today sees it. One that was written down under another check is checked again before anybody uses it. */
  #noteOf(row: Row): PictureNote {
    const note = written(row);
    if (row['judged_by'] === JUDGE_VERSION) return note;
    const { text, hides } = this.#judge(note.text);
    const all = [...note.hides, ...hides];
    const { copy, ...rest } = note;
    return { ...rest, text, hides: all, ...(copy === undefined || all.length > 0 ? {} : { copy }) };
  }
  /** Writes down what the check of today says of notes of an older one. Gives the pictures in which it found more. */
  judgeAgain(most = 200): string[] {
    const store = this.#store();
    const old = store.readTx((r) =>
      r.prepare('SELECT * FROM blob_notes WHERE judged_by <> ? LIMIT ?').all([JUDGE_VERSION, most]),
    );
    return old.flatMap((row) => {
      const note = this.#noteOf(row);
      const before = written(row);
      store.tx((t) => {
        t.prepare(
          `UPDATE blob_notes SET text = ?, hides = ?, judged_by = ?, copy = ?
           WHERE blob = ? AND page = ? AND copy_version = ? AND judged_by = ?`,
        ).run([
          ...[t.clean(note.text, null), JSON.stringify(note.hides), JUDGE_VERSION, note.copy?.blob ?? null],
          ...[note.blob, note.page, Number(row['copy_version']), String(row['judged_by'])],
        ]);
        if (before.copy !== undefined && note.copy === undefined) this.#letGo(t, [before.copy.blob]);
      });
      return note.hides.length > before.hides.length ? [note.blob] : [];
    });
  }

  note(blob: string, page = 0): PictureNote | null {
    const row = this.#store().readTx((r) =>
      r
        .prepare('SELECT * FROM blob_notes WHERE blob = ? AND page = ? AND copy_version = ?')
        .get([blob, page, COPY_VERSION]),
    );
    return row === undefined ? null : this.#noteOf(row);
  }
  /** Every page of a PDF that was read, by its number. */
  pages(blob: string): PictureNote[] {
    return this.#store().readTx((r) =>
      r
        .prepare('SELECT * FROM blob_notes WHERE blob = ? AND page > 0 AND copy_version = ? ORDER BY page')
        .all([blob, COPY_VERSION])
        .map((row) => this.#noteOf(row)),
    );
  }
  /** The note whose copy this is. */
  ofCopy(copy: string): PictureNote | null {
    const row = this.#store().readTx((r) =>
      r.prepare('SELECT * FROM blob_notes WHERE copy = ? ORDER BY json_array_length(hides) DESC').get([copy]),
    );
    return row === undefined ? null : this.#noteOf(row);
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
      if (typeof before?.['copy'] === 'string') this.#letGo(t, [before['copy']]);
      t.prepare(
        `INSERT INTO blob_notes (blob, page, copy_version, copy, width, height, taken_at, pages, text, hides,
           confidence, coverage, careful, judged_by, fault, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run([
        ...[
          n.blob,
          n.page,
          COPY_VERSION,
          n.copy?.blob ?? null,
          n.copy?.width ?? null,
          n.copy?.height ?? null,
        ],
        ...[
          n.takenAt === undefined ? null : t.clean(n.takenAt, null),
          n.pages ?? null,
          t.clean(n.text, null),
        ],
        ...[JSON.stringify(n.hides), n.confidence, n.coverage, n.careful ? 1 : 0, JUDGE_VERSION],
        ...[n.fault ?? null, this.#clock.now()],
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
      const name = t.clean(p.name ?? nameIn(t, p.blob, at.threadId), at.threadId);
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
  /** As a conversation knows it, by its id alone, or as the one does that it goes on from. */
  findIn(blob: string, threadId: string): PictureRef | null {
    return this.#store().readTx((r) => {
      for (let at: string | undefined = threadId; at !== undefined; at = forkOf(r, at)?.threadId) {
        const row = r.prepare('SELECT space FROM threads WHERE id = ?').get([at]);
        const ref =
          row === undefined ? null : this.#find(r, { blob }, { threadId: at, space: String(row['space']) });
        if (ref !== null) return ref;
      }
      return null;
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

  /** Tells the owner of those among their pictures that show a secret. */
  warn(at: PicturePlace, found: readonly PictureNote[]): void {
    const hidden = found.filter((n) => n.hides.length > 0);
    if (hidden.length > 0) this.#store().tx((t) => warnOfSecrets(t, at, hidden));
  }

  /** A description that is there stays until another one takes its place. */
  mark(id: string, o: { state: PictureState; text?: string; readBy?: string; runId?: string }): void {
    this.#store().tx((t) => {
      if (o.text === undefined)
        t.prepare('UPDATE picture_refs SET state = ? WHERE id = ?').run([o.state, id]);
      else
        t.prepare(
          'UPDATE picture_refs SET state = ?, description = ?, read_by = ?, run_id = ? WHERE id = ?',
        ).run([o.state, t.clean(o.text, threadOfRun(t, o.runId)), o.readBy ?? null, o.runId ?? null, id]);
    });
  }

  // -- How often a model has seen one

  /**
   * Those for which the day has room, which is taken for them. Room that this run has taken and not used, as its request
   * was made again before it went, is not taken twice.
   */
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
        'SELECT 1 AS n FROM picture_reads WHERE run_id = ? AND blob = ? AND page = ? AND kind = ? AND step_id IS ? AND sent = 0',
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

  /**
   * A request with these goes out: the room that was taken for each is used. One that goes out again counts again, so that
   * the bound holds for what leaves this Mac (rule 17).
   */
  sent(runId: string, blobs: readonly string[]): void {
    this.#store().tx((t) => {
      // The last that this run has taken for each. A copy stands for its picture, or its page.
      const of = t.prepare(
        `SELECT id, sent FROM picture_reads WHERE run_id = ?1 AND (blob = ?2 OR EXISTS (
           SELECT 1 FROM blob_notes n WHERE n.copy = ?2 AND n.blob = picture_reads.blob AND n.page = picture_reads.page))
         ORDER BY sent, id DESC LIMIT 1`,
      );
      for (const blob of blobs) {
        const row = of.get([runId, blob]);
        if (row === undefined) continue;
        if (row['sent'] === 0)
          t.prepare('UPDATE picture_reads SET sent = 1 WHERE id = ?').run([Number(row['id'])]);
        else
          t.prepare(
            `INSERT INTO picture_reads (space, run_id, step_id, blob, page, kind, sent, created_at)
             SELECT space, run_id, step_id, blob, page, kind, 1, ? FROM picture_reads WHERE id = ?`,
          ).run([this.#clock.now(), Number(row['id'])]);
      }
    });
  }

  // -- The end of things

  /** Takes away what is known of these. The words and the copy of a picture go with the last one that knows it. */
  remove(t: Tx, ids: readonly string[], dropped: (id: string) => void): void {
    const gone = new Set<string>();
    for (const id of ids) {
      dropped(id);
      const row = t.prepare('DELETE FROM picture_refs WHERE id = ? RETURNING blob').get([id]);
      if (row !== undefined) gone.add(String(row['blob']));
    }
    const unname = t.prepare(UNNAME_READS);
    for (const blob of gone) {
      unname.run([blob]);
      if (t.prepare('SELECT 1 AS n FROM picture_refs WHERE blob = ?').get([blob]) === undefined)
        this.#forget(t, blob);
    }
  }
  #forget(t: Tx, blob: string): void {
    const gone = t.prepare('DELETE FROM blob_notes WHERE blob = ? RETURNING copy').all([blob]);
    this.#letGo(
      t,
      gone.flatMap((r) => (typeof r['copy'] === 'string' ? [r['copy']] : [])),
    );
  }
  /** Copies that a note no longer has. The bytes of one that no other note has either go now, as nobody else asks for them. */
  #letGo(t: Tx, copies: readonly string[]): void {
    for (const copy of copies) this.#blobs().dropRef(t, copy);
    this.#eraseUnused(t, copies);
  }
  #eraseUnused(t: Tx, blobs: readonly string[]): void {
    const rows = t
      .prepare('SELECT sha256 FROM blobs WHERE refs = 0 AND sha256 IN (SELECT value FROM json_each(?))')
      .all([JSON.stringify(blobs)]);
    const unused = new Set(rows.map((r) => String(r['sha256'])));
    if (unused.size > 0) this.#blobs().erase(t, (sha256) => unused.has(sha256));
  }
  /** Lets go of what belongs to a file or a conversation that is gone, and of old counts. */
  tidy(dropped: (t: Tx, id: string) => void): void {
    this.#store().tx((t) => {
      const now = this.#clock.now();
      // A file of the host that `look` has opened, which no message has. It is read anew when somebody asks again.
      const opened = t
        .prepare(
          `SELECT sha256 FROM blobs WHERE refs = 0 AND created_at < ?
             AND sha256 IN (SELECT blob FROM picture_refs UNION SELECT blob FROM blob_notes)`,
        )
        .all([now - SWEEP_AGE_MS])
        .map((r) => String(r['sha256']));
      this.#eraseUnused(t, opened);
      const ids = t
        .prepare(
          `SELECT id FROM picture_refs WHERE blob NOT IN (SELECT sha256 FROM blobs)
             OR (thread_id IS NOT NULL AND thread_id NOT IN (SELECT id FROM threads))`,
        )
        .all()
        .map((r) => String(r['id']));
      this.remove(t, ids, (id) => dropped(t, id));
      const notes = t
        .prepare(
          `SELECT DISTINCT blob FROM blob_notes WHERE blob NOT IN (SELECT sha256 FROM blobs)
             OR (created_at < ? AND blob NOT IN (SELECT blob FROM picture_refs))`,
        )
        .all([now - SWEEP_AGE_MS]);
      for (const n of notes) this.#forget(t, String(n['blob']));
      t.prepare('DELETE FROM picture_reads WHERE created_at < ?').run([now - KEPT_READS_MS]);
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
