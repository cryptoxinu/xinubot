import { extname } from 'node:path';
import type { Json, Labels } from '@xinu/proto';
import type { Step } from '../connections/files/steps.ts';
import { sureTime } from '../engine/nights.ts';
import { actionOf } from '../engine/rows.ts';
import { type Action, endedUnseen } from '../engine/types.ts';
import type { IdPrefix } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import type { SeenOf, StrayedInto } from './online/ends.ts';
import type { Watched } from './online/steps.ts';
import { REPEATED_ACTION, keepRepeats } from './purge.ts';

export type EditKind = 'in_place' | 'copy' | 'new';
export type EditState = 'staged' | 'settled' | 'conflict' | 'overwritten' | 'undone';
/** Of an edit at a service: where, when it went out, and by what a later look says whether it is there. */
export interface OnlineEdit {
  account: string;
  /** Whose service it is, as a file is the same one for each account there. An older row does not say it. */
  suite?: string;
  space: string;
  fileId: string;
  name: string;
  /** Null: it never went out. */
  sentAt: number | null;
  watched: Watched[];
  canUndo: boolean;
  /** What did not hold what was written, when it was read again. */
  notWritten?: string[];
  /** Not all of it is as it was to be: the service has said so, or it has hit something else. */
  isPart?: boolean;
  /** The edit that it takes back. */
  undoes?: string;
  /** Of a changed copy: the new file, with its id where the service gives that before the bytes go out. */
  made?: { name: string; fileId: string | null };
  /** How the file is read on which it was planned. Its bytes are `earlier`, until it is known how the edit ended. */
  base?: { name: string; form?: 'gsheet' };
  /** What went out, for whoever holds the sheet against what it was after a stop. */
  steps?: Step[];
  /** The service has said that it took it. */
  isTaken?: boolean;
  /** It was taken, and nobody could read it again: a later look has the last word. */
  isUnseen?: boolean;
  /** What alone was looked at, where that was not all of it. */
  compared?: SeenOf;
  /** What it has done beside its own work. */
  strayed?: StrayedInto;
  /** Nobody had seen how it ended, and a look has found it. Whoever asks for the same once more has to name it. */
  isFound?: boolean;
  /** A later edit used this id, and the conversation that held that edit has since gone. */
  isRepeated?: boolean;
  /** The edits before it of which it does the same once more, as whoever asked for it has said. */
  again?: string[];
  /** The digest of the file as it was read right after. */
  leftAs?: string;
}
/** What a look has found of an edit at a service. */
export interface OnlineEnd {
  /** What does not hold what was written. */
  notWritten?: readonly string[];
  isPart?: boolean;
  isUnseen?: boolean;
  /** It has hit something else than it was meant for, so what it knows of the rows before is not what was there. */
  hasLost?: boolean;
  compared?: SeenOf | undefined;
  strayed?: StrayedInto | null;
  /** It was looked for, as nobody had seen how it ended. */
  isFound?: boolean;
  /** The version of the file that was read after it, by which it is known whose work that is. */
  leftAs?: string;
  /** The edit that it has taken back, all of it. */
  undone?: string;
}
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
  /** What it holds was changed or written by a bot, so no signature of before stands for it (R-548). */
  isAltered: boolean;
  online?: OnlineEdit | null;
  /** The rows of a tracker whose values it writes. */
  records?: readonly string[];
}
export interface EditRow extends Edit {
  id: string;
  state: EditState;
  earlier: string | null;
  createdAt: number;
}
/** An edit at a service that has gone out, and that nobody may do once more without knowing of it. */
export type OpenEdit = EditRow & {
  online: OnlineEdit;
  actionId: string;
  /** What a look has found of it. Null: nobody knows yet what came of it. */
  found: 'whole' | 'part' | null;
  /**
   * Who looks for it. The engine asks for an action that is not known, and for one from before a receipt could say so, which
   * counts as over, nobody but this journal does. Null: it is found, or whoever carried it out has yet to say how it ended.
   */
  looksBy: 'engine' | 'journal' | null;
};

/**
 * Whether somebody has read the file again after this edit. Only a word that says so counts: an edit from before there was
 * one, of which nothing is said, is not known.
 */
export const wasSeen = ({ state, online }: Pick<EditRow, 'state' | 'online'>): boolean =>
  state === 'undone' ||
  (state === 'settled' && (online?.isUnseen === false || (online?.notWritten ?? []).length > 0));

/** Whether an action was allowed since the last restore. No set has all rows of this journal. */
const IS_OF_NOW = "a.epoch = (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'epoch')";
/** Whose end nobody knows yet, by the state of its action. */
const IS_OPEN = "a.state IN ('dispatched', 'unconfirmed')";
const isOpen = ({ state }: Action): boolean => state === 'dispatched' || state === 'unconfirmed';

const DAY_MS = 24 * 60 * 60_000;
/** As long as the keeper of earlier versions promises (L42a). */
const KEPT_DAYS = 30;

const rowOf = (r: Record<string, unknown>): EditRow => ({
  ...{ id: String(r['id']), threadId: String(r['thread_id']), runId: String(r['run_id']) },
  ...{ actionId: r['action_id'] as string | null, kind: r['kind'] as EditKind, path: String(r['path']) },
  ...{ beforeTag: r['before_tag'] as string | null, afterTag: String(r['after_tag']) },
  ...{ diff: JSON.parse(String(r['diff'])) as Json[], labels: JSON.parse(String(r['labels'])) as Labels },
  ...{ ownFlag: r['own_flag'] === 1, isAltered: r['is_altered'] === 1, state: r['state'] as EditState },
  ...{ earlier: r['earlier'] as string | null, createdAt: Number(r['created_at']) },
  online: r['online'] === null ? null : (JSON.parse(r['online'] as string) as OnlineEdit),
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

  /**
   * `old`: the bytes that this replaces in a workspace. For a folder of the owner the keeper has them. Of an edit at a
   * service it is what a look after a stop compares with: the file as it was, or the copy that went out.
   */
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
           own_flag, is_altered, state, earlier, not_after, created_at, online, records)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', ?, ?, ?, ?, ?)`,
      ).run([
        ...[id, e.threadId, e.runId, e.actionId, e.kind, e.path, e.beforeTag, e.afterTag],
        ...[
          JSON.stringify(e.diff),
          JSON.stringify(e.labels),
          e.ownFlag ? 1 : 0,
          e.isAltered ? 1 : 0,
          earlier,
        ],
        ...[now + KEPT_DAYS * DAY_MS, now, e.online == null ? null : JSON.stringify(e.online)],
        e.records === undefined ? null : JSON.stringify(e.records),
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

  /** Right before it goes out: from here on only a look at the service says what came of it. */
  sent(id: string): void {
    this.#online(id, '$.sentAt', this.#p.clock.now());
  }
  /** The service has taken it. `fileId`: of the new file that came of it. */
  taken(id: string, fileId?: string): void {
    this.#p.store().tx((t) => {
      this.#set(t, id, '$.isTaken', true);
      if (fileId !== undefined) this.#set(t, id, '$.made.fileId', fileId);
    });
  }
  /** The read succeeded before a stop, but only recovery is giving the action its receipt. */
  found(id: string): void {
    this.#online(id, '$.isFound', true);
  }
  /** The id that a new file has at the service. */
  madeAs(id: string, fileId: string): void {
    this.#online(id, '$.made.fileId', fileId);
  }
  /** A part of it was not done, whatever a look says of the rest. */
  inPart(id: string): void {
    this.#online(id, '$.isPart', true);
  }
  /** What is known of the undos of this edit that went out before, when none of them has ended it. */
  triedToUndo(id: string, threadId: string): 'in_part' | 'unknown' | undefined {
    const rows = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT json_extract(online, '$.isPart') IS 1 OR json_extract(online, '$.notWritten') IS NOT NULL AS part
             FROM doc_edits
             WHERE thread_id = ? AND json_extract(online, '$.undoes') = ?
               AND json_extract(online, '$.sentAt') IS NOT NULL`,
        )
        .all([threadId, id]),
    );
    if (rows.length === 0) return undefined;
    return rows.some((r) => r['part'] === 1) ? 'in_part' : 'unknown';
  }
  /**
   * It went out, and this is what is known of it. All of it is one commit, so that a stop leaves nothing that reads as
   * more than was seen. What a look compares with stays only while one is still needed.
   */
  finish(id: string, o: OnlineEnd): void {
    const { notWritten = [], isPart = false, isUnseen = false, hasLost = false, undone, leftAs } = o;
    const { compared, strayed = null, isFound = false } = o;
    this.#p.store().tx((t) => {
      if (notWritten.length > 0) this.#set(t, id, '$.notWritten', notWritten);
      if (isPart) this.#set(t, id, '$.isPart', true);
      if (hasLost) this.#set(t, id, '$.canUndo', false);
      if (compared !== undefined) this.#set(t, id, '$.compared', compared);
      if (strayed !== null) this.#set(t, id, '$.strayed', { ...strayed });
      if (isFound) this.#set(t, id, '$.isFound', true);
      if (leftAs !== undefined) this.#set(t, id, '$.leftAs', leftAs);
      this.#set(t, id, '$.isUnseen', isUnseen);
      if (!isUnseen) this.#letGoOfBase(t, id);
      t.prepare("UPDATE doc_edits SET state = 'settled' WHERE id = ?").run([id]);
      if (undone !== undefined) this.#undone(t, undone, id);
    });
    this.#busy.delete(id);
  }
  /** The bytes that a look after a stop compares with. Null: they are gone. */
  earlier({ earlier }: Pick<EditRow, 'earlier'>): Uint8Array | null {
    return earlier === null ? null : this.#p.blobs().readNow(earlier);
  }
  #online(id: string, at: string, value: Json): void {
    this.#p.store().tx((t) => this.#set(t, id, at, value));
  }
  #set(t: Tx, id: string, at: string, value: Json | readonly string[]): void {
    t.prepare(
      'UPDATE doc_edits SET online = json_set(online, ?, json(?)) WHERE id = ? AND online IS NOT NULL',
    ).run([at, JSON.stringify(value), id]);
  }
  #letGoOfBase(t: Tx, id: string): void {
    this.#letGo(t, id);
    t.prepare(
      "UPDATE doc_edits SET online = json_remove(online, '$.base', '$.steps') WHERE id = ? AND online IS NOT NULL",
    ).run([id]);
  }
  /** Nothing of it was done, so there is nothing to tell of it. */
  drop(id: string): void {
    this.#p.store().tx((t) => this.#remove(t, [id]));
    this.#busy.delete(id);
  }

  /** Written, and nobody can see it now: `tidy` looks again. */
  letGo(id: string): void {
    this.#busy.delete(id);
  }

  /** One that another edit has taken back. */
  undone(id: string, by: string): void {
    this.#p.store().tx((t) => this.#undone(t, id, by));
  }
  #undone(t: Tx, id: string, by: string): void {
    t.prepare("UPDATE doc_edits SET state = 'undone', undone_by = ? WHERE id = ?").run([by, id]);
  }

  /** What the file says of an edit whose end nobody has seen. `digestAt`: null for nothing, undefined for unknown. */
  async settle(id: string, digestAt: (row: EditRow) => Promise<string | null | undefined>): Promise<boolean> {
    const row = this.#one('id = ?', id);
    if (row?.state !== 'staged') return row !== null;
    const now = await digestAt(row);
    this.#busy.delete(id);
    if (now === row.afterTag) this.end(id, 'settled');
    // Not one byte of it was written, or a later save stands there; both ways nothing of it can be undone. Of a later save
    // nobody knows whether the edit was under it, so the row stays for as long as somebody asks what became of it.
    else if (now === null || now === row.beforeTag || (now !== undefined && !this.#isAsked(row)))
      this.#p.store().tx((t) => this.#remove(t, [id]));
    return now === row.afterTag;
  }
  /** Whether nobody knows yet what came of the action of an edit. */
  #isAsked({ actionId }: EditRow): boolean {
    const open = `SELECT 1 AS n FROM actions a WHERE a.id = ? AND ${IS_OPEN}`;
    return this.#p.store().readTx((r) => r.prepare(open).get([actionId])) !== undefined;
  }

  read(id: string, threadId: string): EditRow | null {
    const row = this.#one('id = ?', id);
    return row?.threadId === threadId ? row : null;
  }
  ofAction(actionId: string): EditRow | null {
    return this.#one('action_id = ?', actionId);
  }
  /**
   * How the action of an edit stands. `isOfNow`: this installation has allowed it itself, so a row that is missing or that
   * never says `sent` proves that nothing went out. Of what came with a restore nothing proves that. `isOver`: it counts as
   * carried out, so the service has said that it took it.
   */
  standing(actionId: string): { isOfNow: boolean; isOver: boolean } {
    const row = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT ${IS_OF_NOW} AND a.target ->> '$.purged' IS NULL AS now, a.state = 'confirmed' AS over
             FROM actions a WHERE a.id = ?`,
        )
        .get([actionId]),
    );
    return { isOfNow: row?.['now'] === 1, isOver: row?.['over'] === 1 };
  }
  /**
   * What went out to this file and may not go out again by accident, but for the action `but`: whatever nobody knows the end
   * of, and what was found by a look, until somebody has said that it shall be done once more.
   */
  openAt(fileId: string, but: string | undefined): OpenEdit[] {
    return this.#p.store().readTx((r) => {
      const rows = r
        .prepare(
          `SELECT e.*, ${IS_OF_NOW} AS is_of_now FROM doc_edits e JOIN actions a ON a.id = e.action_id
           WHERE e.online ->> '$.fileId' = ?1 AND a.id <> ?2 AND e.state <> 'undone'
             AND e.online ->> '$.isRepeated' IS NOT 1
             AND (${IS_OPEN} OR (a.state = 'confirmed'
               AND (e.online ->> '$.isUnseen' IS NOT 0 OR e.online ->> '$.isFound' = 1)))
           ORDER BY e.created_at, e.id`,
        )
        .all([fileId, but ?? '']);
      const [action, known] = [r.prepare('SELECT * FROM actions WHERE id = ?'), this.#namedAgain(r, fileId)];
      return rows.flatMap((x): OpenEdit[] => {
        const row = rowOf(x);
        const { online, actionId } = row;
        const of = actionId === null ? undefined : action.get([actionId]);
        if (online == null || actionId === null || of === undefined || known.has(row.id)) return [];
        const a = actionOf(of);
        const isSeen = wasSeen(row);
        // Even before recovery gets its turn, the missing receipt cannot allow a second send.
        if (isSeen && (online.isFound === true || isOpen(a))) {
          const isLess = online.isPart === true || (online.notWritten ?? []).length > 0;
          return [{ ...row, online, actionId, found: isLess ? 'part' : 'whole', looksBy: null }];
        }
        // One that this installation has not sent is no open one. Whether another one has, before the restore, nobody knows.
        if (isSeen || (online.sentAt === null && x['is_of_now'] === 1)) return [];
        if (!isOpen(a) && !endedUnseen(a)) return [];
        const looksBy = a.state === 'dispatched' ? null : a.state === 'unconfirmed' ? 'engine' : 'journal';
        return [{ ...row, online, actionId, found: null, looksBy }];
      });
    });
  }
  /**
   * Edits of this file from before a restore whose rows were in no set. All that is left of them is that nobody knows how
   * they ended.
   */
  lostAt(fileId: string): { id: string; account: string }[] {
    const { clock, store } = this.#p;
    return store().readTx((r) => {
      const known = this.#namedAgain(r, fileId);
      return r
        .prepare(
          `SELECT a.* FROM actions a WHERE NOT (${IS_OF_NOW}) AND (${IS_OPEN} OR a.state = 'confirmed')
             AND a.target ->> '$.online' = 1 AND a.target ->> '$.fileId' = ? AND a.created_at > ?
             AND NOT EXISTS (SELECT 1 FROM doc_edits e WHERE e.action_id = a.id)
             AND NOT EXISTS (SELECT 1 FROM meta WHERE key = '${REPEATED_ACTION}' || a.id)
           ORDER BY a.created_at, a.id`,
        )
        .all([fileId, sureTime(r, clock.now()) - KEPT_DAYS * DAY_MS])
        .map(actionOf)
        .filter((a) => (isOpen(a) || endedUnseen(a)) && !known.has(a.id))
        .map((a) => ({ id: a.id, account: a.account ?? '' }));
    });
  }
  /** Those of which a later edit of the file has said that it does the same once more. */
  #namedAgain(r: Pick<Tx, 'prepare'>, fileId: string): Set<string> {
    const rows = r
      .prepare(
        `SELECT j.value AS id FROM doc_edits e, json_each(e.online, '$.again') j WHERE e.online ->> '$.fileId' = ?`,
      )
      .all([fileId]);
    return new Set(rows.map((x) => String(x['id'])));
  }
  /** Whether the flag for a full calculation in the file with this digest is ours alone (rule 9). */
  isOurFlag(tag: string): boolean {
    return this.#one('after_tag = ?', tag)?.ownFlag === true;
  }
  /** Whether a bot has changed or written what the file with this digest holds. It is known as long as the conversation is. */
  isAltered(tag: string): boolean {
    const row = this.#p
      .store()
      .readTx((r) => r.prepare('SELECT 1 FROM doc_edits WHERE after_tag = ? AND is_altered = 1').get([tag]));
    return row !== undefined;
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
    for (const { id, online, actionId } of open.map(rowOf)) {
      if (this.#busy.has(id)) continue;
      if (online == null) await this.settle(id, digestAt);
      // What was sent to a service is looked up there by whoever asks for it. What never went out has changed nothing.
      else if (online.sentAt === null && (actionId === null || this.standing(actionId).isOfNow))
        this.drop(id);
    }
    store().tx((t) => {
      // Once the action is over nobody looks any more, and what a look compares with is a whole file.
      const over = t
        .prepare(
          `SELECT id FROM doc_edits e WHERE online IS NOT NULL AND earlier IS NOT NULL
             AND (state <> 'staged' OR action_id IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.id = e.action_id AND ${IS_OPEN})`,
        )
        .all() as { id: string }[];
      for (const { id } of over) this.#letGoOfBase(t, id);
      const before = sureTime(t, clock.now());
      const old = t.prepare("SELECT id FROM doc_edits WHERE not_after <= ? AND path <> ''").all([before]);
      for (const { id } of old as { id: string }[]) {
        this.#letGo(t, id);
        t.prepare(
          // One of a service whose end nobody has seen would else be looked for among the files here.
          `UPDATE doc_edits SET diff = '[]', path = '', labels = '{}',
             state = CASE WHEN state = 'staged' AND online IS NOT NULL THEN 'conflict' ELSE state END,
             online = NULL WHERE id = ?`,
        ).run([id]);
      }
      const gone = t
        .prepare(
          `SELECT id FROM doc_edits e WHERE thread_id NOT IN (SELECT id FROM threads)
             AND NOT EXISTS (SELECT 1 FROM actions a WHERE a.id = e.action_id AND ${IS_OPEN})`,
        )
        .all() as { id: string }[];
      const ids = gone.map((r) => r.id);
      keepRepeats(t, ids);
      this.#remove(t, ids);
      t.prepare('DELETE FROM meta WHERE key GLOB ? AND created_at <= ?').run([
        `${REPEATED_ACTION}*`,
        before - KEPT_DAYS * DAY_MS,
      ]);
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
}
