import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ErrorCode, JsonObject, Labels, NoticeAction } from '@xinu/proto';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { putNotice } from '../../engine/health.ts';
import { sureTime } from '../../engine/nights.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError, diskError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { Clock } from '../../ports.ts';
import { type BlobStore, type Store, type Tx, openOf } from '../../store/index.ts';
import type { Folders } from '../paths/folders.ts';
import { type PathGuard, isIn, forRead } from '../paths/guard.ts';
import { pathError } from '../paths/open.ts';
import { folded } from '../paths/sensitive.ts';
import { removeTree } from './copy-tree.ts';
import { type FileHost, placeOf } from './host-folder.ts';
import { sha256 } from './hash.ts';
import {
  KEPT_DAYS,
  LEAST_DAYS,
  type Row,
  type State,
  type Why,
  type WordParts,
  backText,
  changedText,
  goneText,
  ofLastRun,
  withoutVersions,
} from './kept-words.ts';
import {
  type MadeFolder,
  copyName,
  copyOf,
  isThere,
  isThing,
  keepCopy,
  makeFolders,
  placeState,
  putPlaceBack,
  removeMade,
  thingAt,
  touchesNow,
  touchesSame,
} from './kept-places.ts';
import { type Beside, besideOf, dropNoted } from './own-copy.ts';
import { type OwnWrite, type Publish, presentAt, replaceOwn, settle, temporaryFor } from './safe-write.ts';
import type { ToTrash } from './trash.ts';
import { digestOf } from './tree.ts';

const POINTS = [
  'kept_before_row',
  'kept_after_row',
  'kept_after_place',
  'kept_after_restore',
  'kept_before_told',
  'kept_before_copy_goes',
] as const;
FAULT: defineFaultPoints('L42a', POINTS);

const DAY_MS = 24 * 60 * 60_000;
/** All versions together. The oldest make room once they are older than `LEAST_DAYS`; else the change asks. */
export const MAX_KEPT_BYTES = 2_000_000_000;
/** What one act may move to the Trash and still be taken back. A larger one asks (R-535). */
export const MAX_KEPT_AT_ONCE = 1_000_000_000;
/** The notice with Undo, the one that says how it went, and the one of a save that got a name of its own. */
export const CHANGED = 'files_changed';
export const PUT_BACK = 'files_put_back';
const SAVED_BESIDE = 'files_saved_beside';

export interface Change {
  runId: string;
  folderId: string;
  /** The real path. */
  path: string;
  /** What stands there, or null for nothing. */
  old: { data: Uint8Array; sha256: string } | null;
  next: Uint8Array;
  /** Looks once more after a moment, for a program that has the file open and saves it as a whole (L45 rule 20). */
  looksTwice?: true;
  /** Throws when it is over by now. It is asked right before the file changes, and then nothing does. */
  mayGo?: () => void;
}
/** `crossed`: somebody saved over it at once. `unseen`: nobody can read it now. */
export type Seen = 'written' | 'crossed' | 'unseen';
/** How long a program may take to save what it has open. */
const SECOND_LOOK_MS = 2_000;
/** A move, something that came out of a workspace, or what goes to the Trash. */
export interface Placing {
  kind: 'move' | 'made' | 'trash';
  runId: string;
  folderId: string;
  /** Where it was; of `made` where it comes to stand. */
  path: string;
  movedTo?: string;
  /** The digest of everything in it. */
  tree: string;
  /** Of `trash`: what a copy of it takes. */
  bytes?: number;
  /** The folders that were made for it. Undo takes them away again when they are empty. */
  madeFolders?: readonly MadeFolder[];
  /** Of `trash`: ends the copy, and then nothing goes there. */
  stop?: AbortSignal;
}
const rowOf = (r: Record<string, unknown>): Row => ({
  ...{ id: Number(r['id']), runId: String(r['run_id']), folderId: String(r['folder_id']) },
  ...{ kind: r['kind'] as Row['kind'], movedTo: r['moved_to'] as string | null, bytes: Number(r['bytes']) },
  ...{ path: String(r['path']), temporary: r['temporary'] as string | null },
  ...{ oldBlob: r['old_blob'] as string | null, newDigest: String(r['new_digest']) },
  ...{ cardId: r['card_id'] as string | null, state: r['state'] as State, why: r['why'] as Why | null },
  ...{ askedAt: r['asked_at'] as number | null, backCard: r['back_card'] as string | null },
  askedAfter: r['asked_after'] as number | null,
  madeFolders: JSON.parse(String(r['made_folders'])) as MadeFolder[],
  thingId: r['thing_id'] as string | null,
  putAside: r['put_aside'] as string | null,
  createdAt: Number(r['created_at']),
});
/** What Undo can still take back. */
const canGoBack = (r: Row): boolean => r.state === 'written' || r.state === 'crossed' || r.state === 'undo';

export interface KeeperParts {
  host?: FileHost;
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  log: Logger;
  folders: Pick<Folders, 'list' | 'isAway' | 'refresh'>;
  guard: Pick<PathGuard, 'resolve'>;
  toTrash: ToTrash;
  publish: Publish;
  /** What a file bears beside its bytes goes along to the one that replaces it. */
  carry?: OwnWrite['carry'];
  /** Where copies of what went to the Trash lie. No bot can reach it. */
  folder: string;
  /** For tests. */
  maxBytes?: number;
}

/**
 * The versions that stood in the files of the owner before a bot changed them, and the way back (L42a rule 7). Whoever
 * writes through `replace` may say `keepsEarlier`: the bytes are kept before the file is touched, or it is not touched.
 */
export class KeptFiles {
  readonly #p: KeeperParts;
  /** Rows whose file is being written now. Nobody else judges them. */
  readonly #busy = new Set<number>();
  /** What was asked for is put back one after the other. */
  #work: Promise<void> = Promise.resolve();
  #stopping = false;

  constructor(p: KeeperParts) {
    this.#p = p;
  }

  /** Writes a file of the owner that a version is kept of. Answers what stands there now. */
  async replace(c: Change): Promise<Seen> {
    FAULT: await faultAt('kept_before_row');
    let made: MadeFolder[] = [];
    try {
      if (!c.folderId.startsWith('fld_H')) made = makeFolders(dirname(c.path));
    } catch (e) {
      throw pathError(e, dirname(c.path));
    }
    let row: Row;
    try {
      row = this.#p.store().tx((t) => this.#keep(t, c, made));
    } catch (e) {
      await removeMade(made, this.#p.log);
      throw e;
    }
    this.#busy.add(row.id);
    let isOut = false;
    try {
      FAULT: await faultAt('kept_after_row');
      await this.#write(c.path, c.next, {
        ...{ old: c.old?.sha256 ?? null, temporary: row.temporary ?? temporaryFor(c.path) },
        ...{ row, isOut: (now: boolean) => void (isOut = now) },
        ...(c.looksTwice === true ? { pause: () => this.#pause() } : {}),
        ...(c.mayGo && { mayGo: c.mayGo }),
      });
      // The file is written, so nothing here may say that it was not. The next look finds what is missing.
      return await this.#look(row);
    } catch (e) {
      // Whatever was thrown, the file says best whether our bytes are in it.
      const now = isOut ? row.newDigest : await this.#digestAt(row);
      if (now === row.newDigest || (typeof now === 'object' && now !== null)) await this.#look(row);
      else
        this.#p.store().tx((t) => {
          this.#drop(t, row);
        });
      if (now !== row.newDigest) await removeMade(made, this.#p.log);
      throw e;
    } finally {
      this.#busy.delete(row.id);
    }
  }

  #pause(): Promise<void> {
    return new Promise((resolve) => {
      this.#p.clock.setTimer(SECOND_LOOK_MS, resolve);
    });
  }

  /**
   * Writes a file of the owner that no version is kept of: the owner has said yes to this very change, and nothing stood
   * there, or there is no room for it.
   */
  write(c: Change): Promise<void> {
    return this.#write(c.path, c.next, {
      ...{ old: c.old?.sha256 ?? null, temporary: temporaryFor(c.path) },
      ...{ row: c, isOut: () => undefined },
      ...(c.mayGo && { mayGo: c.mayGo }),
    });
  }

  async #write(
    path: string,
    next: Uint8Array,
    o: {
      row: Pick<Row, 'runId' | 'folderId' | 'path'>;
      old: string | null;
      temporary: string;
      isOut: (now: boolean) => void;
      pause?: () => Promise<void>;
      mayGo?: () => void;
    },
  ): Promise<void> {
    const moves = this.#where("kind = 'move' AND state <> 'undone'").filter(
      (r) => r.movedTo === path && isThing(path, r.thingId),
    );
    try {
      if (o.row.folderId.startsWith('fld_H')) {
        const at = forRead(this.#p.guard, path, o.row.runId);
        if (!this.#p.host || at.folderId !== o.row.folderId || at.zone !== 'folder_write')
          throw new XinuError('permission_missing', 'This folder is closed.');
        o.mayGo?.();
        await this.#p.host().call('files.write', {
          place: placeOf(at),
          data: Buffer.from(next).toString('base64'),
          expectedSha256: o.old,
        });
        o.isOut(true);
      } else {
        const { publish, carry } = this.#p;
        await replaceOwn(path, next, { ...o, publish, ...(carry && { carry }) });
      }
    } catch (e) {
      const savedAs = e instanceof XinuError ? e.details?.['savedAs'] : undefined;
      if (typeof savedAs === 'string') this.#p.store().tx((t) => void sayBoth(t, o.row, savedAs));
      throw e;
    }
    // It is another file on the disk now, and for Undo of the move still the one that was moved.
    if (moves.length > 0)
      this.#p.store().tx((t) => {
        for (const row of moves) noteThing(t, row, path);
      });
  }

  /**
   * Does something with a file or folder of the owner that Undo can take back: what is needed for that is kept first, or
   * nothing is done. `act` gets the place for a copy that a move to another disk needs on its way. What it is stands in the
   * row before there is anything of it, so that after a kill that very copy goes, and none that only looks like it.
   */
  async place(c: Placing, act: (beside?: Beside) => Promise<void>): Promise<void> {
    let row = this.#p.store().tx((t) => {
      if (c.kind === 'trash') this.#makeRoom(t, c.bytes ?? 0);
      const now = this.#p.clock.now();
      const made = t
        .prepare(
          `INSERT INTO kept_files (run_id, folder_id, kind, path, moved_to, new_digest, bytes, thing_id, made_folders,
             not_after, state, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kept', ?) RETURNING *`,
        )
        .get([
          ...[c.runId, c.folderId, c.kind, c.path, c.movedTo ?? null, c.tree, c.bytes ?? 0],
          c.kind === 'made' ? null : thingAt(c.path),
          ...[JSON.stringify(c.madeFolders ?? []), now + KEPT_DAYS * DAY_MS, now],
        ]);
      if (made === undefined) throw new XinuError('tool_failed', 'what is needed for Undo could not be kept');
      return rowOf(made);
    });
    this.#busy.add(row.id);
    const beside: Beside = {
      folder: besideOf(c.movedTo ?? c.path, 'copy'),
      notes: (note) => {
        this.#noteBeside(row, note);
        row = { ...row, temporary: note };
      },
    };
    let hasFailed = true;
    try {
      FAULT: await faultAt('kept_after_row');
      if (c.kind === 'trash') await keepCopy(this.#p.folder, row, c.stop);
      await (c.kind === 'trash' ? act() : act(beside));
      hasFailed = false;
      FAULT: await faultAt('kept_after_place');
    } finally {
      // Whether it was done or not, the files say it best.
      await this.#look(row, hasFailed);
      this.#busy.delete(row.id);
    }
  }

  /**
   * Whether these very bytes, which stood at this path, are still where a bot moved them, or in the copy of what it put
   * into the Trash. By the path alone nobody can say it: another file can have come to stand there since.
   */
  async hasElsewhere(path: string, sha256: string): Promise<boolean> {
    for (const row of this.#where("kind IN ('move', 'trash') AND state <> 'undone'")) {
      if (!isIn(path, row.path)) continue;
      const now = row.kind === 'trash' ? copyOf(this.#p.folder, row) : (row.movedTo ?? row.path);
      const at = `${now}${path.slice(row.path.length)}`;
      try {
        if (lstatSync(at).isFile() && (await digestOf(realpathSync.native(at))) === sha256) return true;
      } catch {
        // It is gone, or nobody can read it. Then a second copy does no harm.
      }
    }
    return false;
  }

  /** Whether a version of this size can be kept, once those that are old enough have made room. */
  hasRoomFor(bytes: number): boolean {
    return this.#p.store().readTx((r) => {
      const goes = new Set(this.#oldRuns(r).map((x) => x.id));
      const stays = r
        .prepare('SELECT * FROM kept_files WHERE old_blob IS NOT NULL OR bytes > 0')
        .all()
        .map(rowOf);
      return (
        bytesOf(
          r,
          stays.filter((x) => !goes.has(x.id)),
        ) +
          bytes <=
        this.#max
      );
    });
  }
  get #max(): number {
    return this.#p.maxBytes ?? MAX_KEPT_BYTES;
  }

  /** Rows of runs that are older than the owner was promised at least, and that nobody wants back, the oldest first. */
  #oldRuns(r: Pick<Tx, 'prepare'>): Row[] {
    const rows = r.prepare('SELECT * FROM kept_files ORDER BY id').all().map(rowOf);
    const end = sureTime(r, this.#p.clock.now()) - LEAST_DAYS * DAY_MS;
    const stay = new Set(
      rows
        .filter((x) => x.createdAt > end || x.state === 'undo' || x.state === 'kept' || this.#busy.has(x.id))
        .map((x) => x.runId),
    );
    return rows.filter((x) => !stay.has(x.runId));
  }

  /** A run goes as a whole, so that Undo never stops half-way back. */
  #makeRoom(t: Tx, bytes: number): void {
    const size = (): number => bytesOf(t, t.prepare('SELECT * FROM kept_files').all().map(rowOf)) + bytes;
    const old = this.#oldRuns(t);
    for (const runId of new Set(old.map((r) => r.runId))) {
      if (size() <= this.#max) return;
      this.#letGo(
        t,
        old.filter((r) => r.runId === runId),
      );
    }
    if (size() > this.#max)
      throw new XinuError('conflict', 'there is no room to keep the version before. Try again');
  }

  #keep(t: Tx, c: Change, madeFolders: readonly MadeFolder[]): Row {
    // By these labels nothing that comes back out of here is ever more trusted than the folder is (rule 7).
    const labels = labelsIn(c.folderId, runOf(t, c.runId).space);
    const now = this.#p.clock.now();
    if (c.old !== null) this.#makeRoom(t, c.old.data.length);
    const old = c.old === null ? null : this.#p.blobs().putIn(t, c.old.data, { ...ABOUT, labels }).sha256;
    if (old !== null) this.#p.blobs().addRef(t, old);
    const row = t
      .prepare(
        `INSERT INTO kept_files (run_id, folder_id, path, temporary, old_blob, new_digest, made_folders, not_after, state,
           created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'kept', ?) RETURNING *`,
      )
      .get([
        ...[c.runId, c.folderId, c.path, temporaryFor(c.path), old, sha256(c.next)],
        ...[JSON.stringify(madeFolders), now + KEPT_DAYS * DAY_MS, now],
      ]);
    if (row === undefined) throw new XinuError('tool_failed', 'the version before could not be kept');
    return rowOf(row);
  }

  /** What became of a file that was to be written: the file itself says it. While nobody can read it, the row waits. */
  async #look(row: Row, hasFailed = false): Promise<Seen> {
    try {
      if (row.kind !== 'change') {
        if (this.#closed(row) !== null) return 'unseen';
        await this.#clearCopy(row);
        const state = await placeState(row, { kept: this.#p.folder, hasFailed });
        this.#p.store().tx((t) => {
          if (state === null) this.#drop(t, row);
          else this.#tell(t, row, state);
          // On another disk it is another file. What is not as it was moved is told by what it was before.
          if (state === 'written' && row.movedTo !== null) noteThing(t, row, row.movedTo);
        });
        if (state === null) await removeMade(row.madeFolders, this.#p.log);
        return 'written';
      }
      await this.#clear(row, { ours: row.newDigest, old: row.oldBlob });
      const now = await this.#digestAt(row);
      if (typeof now === 'object' && now !== null) return 'unseen';
      const seen = now === row.newDigest ? 'written' : 'crossed';
      this.#p.store().tx((t) => {
        if (now === row.oldBlob && now !== row.newDigest) this.#drop(t, row);
        else this.#tell(t, row, seen);
      });
      if (now === null) await removeMade(row.madeFolders, this.#p.log);
      return seen;
    } catch (e) {
      this.#p.log.error('files.kept', e, { run: row.runId });
      return 'unseen';
    }
  }

  #noteBeside({ id }: Row, note: string | null): void {
    this.#p.store().tx((t) => {
      t.prepare('UPDATE kept_files SET temporary = ? WHERE id = ?').run([note, id]);
    });
  }

  /**
   * Of what was moved: lets go of the copy that was on its way to another disk. One that stays does no harm but to be
   * there, so what the row is about goes on.
   */
  async #clearCopy(row: Row): Promise<void> {
    if (row.kind === 'trash' || row.temporary === null) return;
    try {
      await dropNoted(row.temporary);
      this.#noteBeside(row, null);
    } catch (e) {
      this.#p.log.error('files.left_copy', e, { run: row.runId });
    }
  }

  /** Lets go of the file beside it. Where a save of the owner was in it, that is in its place again, or named. */
  async #clear(row: Row, o: { ours: string; old: string | null }): Promise<void> {
    if (row.temporary === null || row.folderId.startsWith('fld_H') || this.#closed(row) !== null) return;
    const { kept } = await settle(row.path, { ...o, temporary: row.temporary, publish: this.#p.publish });
    this.#p.store().tx((t) => {
      t.prepare('UPDATE kept_files SET temporary = NULL WHERE id = ?').run([row.id]);
      if (kept !== 'nothing' && kept !== 'in its place') sayBoth(t, row, kept);
    });
  }

  /** The digest of what stands there, null for nothing in a folder that is there, or why nobody can say it now. */
  async #digestAt(row: Row): Promise<string | null | { why: Why }> {
    const why = this.#closed(row);
    if (why !== null) return { why };
    try {
      const at = forRead(this.#p.guard, row.path, row.runId);
      return (await presentAt(at, this.#p.host))?.sha256 ?? null;
    } catch (e) {
      return { why: whyOf(e) };
    }
  }

  /** Why the bots of this space have no way to the file now, and null when they have. */
  #closed(row: Row): 'away' | 'closed' | 'unlike' | null {
    if (this.#p.folders.isAway(row.folderId)) return 'away';
    try {
      for (const path of [row.path, ...(row.movedTo === null ? [] : [row.movedTo])]) {
        const mate =
          row.kind === 'move' &&
          row.movedTo &&
          (row.state === 'undo' || row.state === 'kept') &&
          row.thingId !== null &&
          thingAt(path) === row.thingId
            ? path === row.path
              ? row.movedTo
              : row.path
            : undefined;
        const at =
          row.kind === 'change'
            ? forRead(this.#p.guard, path, row.runId)
            : this.#p.guard.resolve(path, row.runId, mate);
        if (
          row.kind === 'change' &&
          row.folderId.startsWith('fld_H') &&
          (!at.hostChoice || at.folderId !== row.folderId)
        )
          return 'closed';
        // In other capitals it is still the same file, which a rename can have given them.
        if (folded(at.real) !== folded(path)) return 'unlike';
        // The owner may have closed the folder and opened it again, which counts as well.
        if (at.zone !== 'folder_write') return 'closed';
      }
      return null;
    } catch (e) {
      if (e instanceof XinuError) return 'closed';
      throw e;
    }
  }

  /** One open notice for each conversation, written again with each file. After the owner has closed it, a new one begins. */
  #tell(t: Tx, row: Row, state: State): void {
    const run = runOf(t, row.runId);
    const labels = labelsIn(row.folderId, run.space);
    const open = t
      .prepare(
        `SELECT id FROM cards WHERE thread_id = ? AND kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = ?`,
      )
      .get([run.threadId, CHANGED]);
    const cardId =
      open === undefined
        ? putNotice(t, {
            ...{ code: CHANGED, text: changedText([{ ...row, state }], this.#words(t)), labels },
            actions: ['undo', 'ack'],
            ...{ runId: row.runId, threadId: run.threadId },
          })
        : String(open['id']);
    t.prepare('UPDATE kept_files SET state = ?, card_id = ? WHERE id = ?').run([state, cardId, row.id]);
    if (open !== undefined && cardId !== null) this.#rewrite(t, cardId, labels);
  }

  /** The notice says what can be taken back now, and has the buttons for just that. */
  #rewrite(t: Tx, cardId: string, labels?: Labels): void {
    const rows = rowsOfCard(t, cardId).filter(canGoBack);
    if (rows.length === 0) return;
    const more = ofLastRun(rows).length < rows.length;
    const actions: NoticeAction[] = ['undo', ...(more ? (['undo_all'] as const) : []), 'ack'];
    t.updateCard(cardId, {
      body: { code: CHANGED, text: changedText(rows, this.#words(t)), actions },
      ...(labels === undefined ? {} : { labels }),
    });
  }

  #words(t: Tx): WordParts {
    return { folders: this.#p.folders.list(), now: this.#p.clock.now(), zone: ownerZone(t) };
  }

  /**
   * The buttons of the notice, also of one that the owner has closed: Undo takes back the last run on it, and "Undo all"
   * each. The files follow once its transaction has committed. 'stays': more can be taken back.
   */
  undo(t: Tx, cardId: string, all: boolean): 'final' | 'stays' {
    const now = this.#p.clock.now();
    const rows = rowsOfCard(t, cardId).filter((r) => canGoBack(r) && !this.#busy.has(r.id));
    if (rows.length === 0) throw new XinuError('not_found', 'the versions before are not kept any more');
    const ready = rows.filter((r) => r.state !== 'undo');
    const asked = all ? ready : ofLastRun(ready);
    // Each press has a time of its own, also two within a millisecond, and also of two notices: what is told of one
    // press goes into the conversation of its notice, with its labels.
    let at = Math.max(now, ...rowsOfCard(t, cardId).map((r) => (r.askedAt ?? 0) + 1));
    const isTaken = t.prepare('SELECT 1 FROM kept_files WHERE asked_at = ? LIMIT 1');
    while (isTaken.get([at]) !== undefined) at += 1;
    for (const { id } of asked)
      t.prepare(
        `UPDATE kept_files SET state = 'undo', asked_at = ?, asked_after = (SELECT max(id) FROM kept_files)
         WHERE id = ?`,
      ).run([at, id]);
    openOf(t).afterCommit.push(() => void this.resume());
    return asked.length < ready.length ? 'stays' : 'final';
  }

  /**
   * Goes on with what a stop, a crash or a failure left open: files that were written and not yet told of, and those to
   * put back. It never throws.
   */
  resume(): Promise<void> {
    this.#work = this.#work
      .then(() => this.#goOn())
      .catch((e: unknown) => this.#p.log.error('files.kept', e, {}));
    return this.#work;
  }

  /** Ends after the file at hand. The next start goes on with the rest. */
  async stop(): Promise<void> {
    this.#stopping = true;
    await this.#work;
  }

  async #goOn(): Promise<void> {
    await this.#p.folders.refresh?.();
    await this.#sweepCopies();
    for (const row of this.#where("state = 'kept'"))
      if (!this.#busy.has(row.id) && !this.#stopping) await this.#look(row);
    // Those of a press that were all put back, too, as long as nobody was told.
    const open = this.#where("state = 'undo' OR (asked_at IS NOT NULL AND back_card IS NULL)");
    for (const askedAt of new Set(open.map((r) => r.askedAt)))
      if (askedAt !== null && !this.#stopping) await this.#putBack(askedAt);
  }

  #where(what: string): Row[] {
    return this.#p
      .store()
      .readTx((r) => r.prepare(`SELECT * FROM kept_files WHERE ${what} ORDER BY id`).all().map(rowOf));
  }

  /**
   * One press of Undo, the last change first, so that a file changed twice goes back through both. A file that cannot be
   * reached now stays asked for.
   */
  async #putBack(askedAt: number): Promise<void> {
    for (const row of this.#where('asked_at IS NOT NULL')
      .filter((r) => r.askedAt === askedAt)
      .toReversed()) {
      if (this.#stopping) return;
      if (row.state !== 'undo') continue;
      // What an earlier change left there is not to be seen before the later one is back.
      const became = this.#later(row) ?? (await this.#restore(row));
      FAULT: await faultAt('kept_after_restore');
      this.#p.store().tx((t) => {
        t.prepare('UPDATE kept_files SET state = ?, why = ? WHERE id = ?').run([
          became.state,
          became.why,
          row.id,
        ]);
        if (became.state === 'undone') this.#dropCopy(t, row);
      });
    }
    FAULT: await faultAt('kept_before_told');
    this.#p.store().tx((t) => {
      this.#tellBack(t, askedAt);
    });
  }

  /**
   * What a later change of the same file, that is not back, makes of this one. What stands there now can look like the
   * work of this one, and what the owner wrote in between is then only in the version that the later one kept.
   */
  #later(row: Row): Pick<Row, 'state' | 'why'> | undefined {
    const all = this.#where("state <> 'undone'").filter((r) => r.id > row.id && touchesSame(r, row));
    // One that is asked for, or not looked at yet, can still go back.
    const waits = all.find((r) => r.state === 'undo' || r.state === 'kept');
    if (waits !== undefined) return { state: 'undo', why: waits.why };
    // What has come to stand in the old place since is seen to when this one goes back there.
    const later = all.find((r) => touchesNow(r, row));
    if (later === undefined) return undefined;
    return { state: 'left', why: later.kind === 'change' ? 'edited' : 'moved' };
  }

  /** One notice for each press. While something waits it is written again when there is news, and not at each try. */
  #tellBack(t: Tx, askedAt: number): void {
    const rows = t
      .prepare('SELECT * FROM kept_files WHERE asked_at = ? ORDER BY id')
      .all([askedAt])
      .map(rowOf);
    const cardId = rows.find((r) => r.cardId !== null)?.cardId ?? null;
    if (cardId === null) return;
    const body = { code: PUT_BACK, text: backText(rows, this.#words(t)), actions: ['ack' as const] };
    const told = rows.find((r) => r.backCard !== null)?.backCard ?? null;
    const before =
      told === null
        ? undefined
        : t.prepare("SELECT state, json_extract(body, '$.text') AS text FROM cards WHERE id = ?").get([told]);
    let backCard = told;
    if (before?.['state'] === 'open' && told !== null) {
      if (before['text'] !== body.text) t.updateCard(told, { body });
    } else if (before?.['text'] !== body.text) {
      const card = t.prepare('SELECT thread_id, labels, run_id FROM cards WHERE id = ?').get([cardId]);
      if (card === undefined) return;
      backCard = putNotice(t, {
        ...{ code: PUT_BACK, text: body.text, labels: JSON.parse(String(card['labels'])) as Labels },
        ...{ threadId: String(card['thread_id']), runId: String(card['run_id']) },
      });
    }
    t.prepare('UPDATE kept_files SET back_card = ? WHERE asked_at = ?').run([backCard, askedAt]);
    this.#rewrite(t, cardId);
    if (!rowsOfCard(t, cardId).some(canGoBack)) this.#close(t, cardId, body.text);
  }

  /** Nothing stands behind this notice any more, so it has no button that would do nothing. */
  #close(t: Tx, cardId: string, text: string): void {
    const isOpen = t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([cardId]);
    const body = { code: CHANGED, text, actions: ['ack' as const] };
    t.updateCard(cardId, isOpen === undefined ? { body } : { body, state: 'resolved', resolvedBy: null });
  }

  /** Puts one file back, if it is still what the bot wrote. Twice does no harm: a crash can come in between. */
  async #restore(row: Row): Promise<Pick<Row, 'state' | 'why'>> {
    const waits = (why: Why) => ({ state: 'undo', why }) as const;
    let at: 'reading' | 'writing' = 'reading';
    try {
      if (row.kind !== 'change') {
        const why = this.#closed(row);
        at = 'writing';
        if (why !== null) return waits(why);
        await this.#clearCopy(row);
        if (row.kind !== 'trash' && this.#isBackSince(row))
          return row.kind === 'move' ? { state: 'left', why: 'moved' } : { state: 'undone', why: null };
        const became = await putPlaceBack(row, {
          ...{ kept: this.#p.folder, toTrash: this.#p.toTrash },
          aside: (path) =>
            this.#p.store().tx((t) => {
              t.prepare('UPDATE kept_files SET put_aside = ? WHERE id = ?').run([path, row.id]);
            }),
          beside: (note) => {
            this.#noteBeside(row, note);
          },
        });
        if (became.state === 'undone') await removeMade(row.madeFolders, this.#p.log);
        return became;
      }
      if (this.#isBackSince(row)) return { state: 'undone', why: null };
      const old = row.oldBlob;
      if (row.temporary !== null && old !== null) await this.#clear(row, { ours: old, old: row.newDigest });
      const now = await this.#digestAt(row);
      if (typeof now === 'object' && now !== null) return waits(now.why);
      if (now === old) {
        if (old === null) await removeMade(row.madeFolders, this.#p.log);
        return { state: 'undone', why: null };
      }
      if (now === null) return waits('gone');
      if (now !== row.newDigest) return { state: 'left', why: 'edited' };
      if (old === null) {
        const destination = forRead(this.#p.guard, row.path, row.runId);
        if (destination.hostChoice) {
          if (!this.#p.host || destination.folderId !== row.folderId) return waits('closed');
          await this.#p.host().call('files.trash', { place: placeOf(destination) });
        } else await this.#p.toTrash(row.path, new AbortController().signal);
        await removeMade(row.madeFolders, this.#p.log);
        return { state: 'undone', why: null };
      }
      const bytes = await this.#bytes(old);
      at = 'writing';
      const temporary = temporaryFor(row.path);
      this.#p.store().tx((t) => {
        t.prepare('UPDATE kept_files SET temporary = ? WHERE id = ?').run([temporary, row.id]);
      });
      await this.#write(row.path, bytes, {
        ...{ row, old: row.newDigest, temporary, isOut: () => undefined },
      });
      return { state: 'undone', why: null };
    } catch (e) {
      this.#p.log.error('files.put_back', e, { run: row.runId });
      if (at === 'reading') return waits('lost');
      // The owner saved at that very moment.
      if (row.kind !== 'change' && e instanceof XinuError && e.code === 'conflict')
        return { state: 'left', why: 'taken' };
      if (e instanceof XinuError && e.code === 'conflict') {
        const now = await this.#digestAt(row);
        if (typeof now === 'string' && now !== row.newDigest) return { state: 'left', why: 'edited' };
      }
      return waits(whyOf(e));
    }
  }

  /**
   * Whether what stood in its place before is there again, because an older move or the Trash was taken back after this
   * one. It can have the same bytes, and it is the owner's own.
   */
  #isBackSince(row: Row): boolean {
    const at = row.movedTo ?? row.path;
    return this.#where("kind IN ('move', 'trash') AND state = 'undone'").some(
      (r) => r.id < row.id && row.id <= (r.askedAfter ?? 0) && isIn(at, r.path),
    );
  }

  async #bytes(blob: string): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for await (const part of this.#p.blobs().open(blob)) parts.push(part);
    const all = Buffer.concat(parts);
    if (sha256(all) !== blob) throw new XinuError('tool_failed', 'the version before is not whole');
    return all;
  }

  /** Lets go of what is older than the owner was promised, and of the notices that nothing stands behind any more. */
  expire(t: Tx): void {
    const old = t
      .prepare('SELECT * FROM kept_files WHERE not_after <= ?')
      .all([sureTime(t, this.#p.clock.now())])
      .map(rowOf)
      .filter((r) => !this.#busy.has(r.id));
    this.#letGo(t, old);
  }

  #letGo(t: Tx, rows: readonly Row[]): void {
    const words = this.#words(t);
    for (const cardId of new Set(rows.map((r) => r.cardId))) {
      const its = rows.filter((r) => r.cardId === cardId);
      const could = its.filter(canGoBack);
      for (const row of its) this.#drop(t, row);
      if (cardId === null || could.length === 0) continue;
      this.#rewrite(t, cardId);
      if (!rowsOfCard(t, cardId).some(canGoBack)) this.#close(t, cardId, goneText(could, words));
    }
  }

  #drop(t: Tx, row: Row): void {
    t.prepare('DELETE FROM kept_files WHERE id = ?').run([row.id]);
    if (row.oldBlob !== null) this.#p.blobs().dropRef(t, row.oldBlob);
    this.#dropCopy(t, row);
  }

  #dropCopy(t: Tx, row: Row): void {
    if (row.kind !== 'trash') return;
    t.prepare('UPDATE kept_files SET bytes = 0 WHERE id = ?').run([row.id]);
    openOf(t).afterCommit.push(() => void this.#removeCopy(copyName(row)));
  }
  async #removeCopy(name: string): Promise<void> {
    FAULT: await faultAt('kept_before_copy_goes');
    try {
      const folder = join(this.#p.folder, name);
      if (!isThere(folder)) return;
      await removeTree(folder);
    } catch (e) {
      // The next look at them takes it away.
      this.#p.log.error('files.kept_copy', e, {});
    }
  }
  /** Copies that no row stands for any more, as after a purge, a restore or a kill. */
  async #sweepCopies(): Promise<void> {
    if (!isThere(this.#p.folder)) return;
    const known = new Set(this.#where("kind = 'trash' AND state <> 'undone'").map(copyName));
    for (const name of readdirSync(this.#p.folder)) if (!known.has(name)) await this.#removeCopy(name);
  }
}

/**
 * After a restore. The sets hold no versions before (L34), and what stands in the files now nobody has compared, so no
 * notice offers Undo and none says that Xinu Bot tries again.
 */
export function endUndo(t: Tx): void {
  t.prepare('DELETE FROM kept_files').run();
  const cards = t
    .prepare(
      `SELECT id, json_extract(body, '$.code') AS code, json_extract(body, '$.text') AS text FROM cards
       WHERE kind = 'notice' AND (json_extract(body, '$.code') = ? AND EXISTS
           (SELECT 1 FROM json_each(body, '$.actions') WHERE value IN ('undo', 'undo_all'))
         OR json_extract(body, '$.code') = ? AND state = 'open') ORDER BY id`,
    )
    .all([CHANGED, PUT_BACK]);
  for (const { id, code, text } of cards) {
    const now = withoutVersions(String(text), code === CHANGED ? 'changed' : 'back');
    if (now !== text) t.updateCard(String(id), { body: { code: String(code), text: now, actions: ['ack'] } });
  }
}

const ABOUT = { mediaType: 'application/octet-stream', origin: 'untrusted' } as const;
const labelsIn = (folderId: string, space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`folder:${folderId}`] },
});
const noteThing = (t: Tx, { id }: Row, path: string): void =>
  void t.prepare('UPDATE kept_files SET thing_id = ? WHERE id = ?').run([thingAt(path), id]);
const rowsOfCard = (t: Tx, cardId: string): Row[] =>
  t.prepare('SELECT * FROM kept_files WHERE card_id = ? ORDER BY id').all([cardId]).map(rowOf);
function runOf(t: Tx, runId: string): { threadId: string; space: string } {
  const run = t.prepare('SELECT thread_id, space FROM runs WHERE id = ?').get([runId]);
  if (run === undefined) throw new XinuError('not_found', 'the run is gone');
  return { threadId: String(run['thread_id']), space: String(run['space']) };
}
/** Two saves of the owner met one change. The newer one is in its place, and the other one has a name of its own. */
function sayBoth(
  t: Tx,
  { runId, folderId, path }: Pick<Row, 'runId' | 'folderId' | 'path'>,
  savedAs: string,
): void {
  const { threadId, space } = runOf(t, runId);
  putNotice(t, {
    code: SAVED_BESIDE,
    text: `You saved a file while it was being changed. Both are there: ${visible(path)} and ${visible(savedAs)}.`,
    ...{ threadId, runId, labels: labelsIn(folderId, space) },
  });
}
/** The same bytes are there once, however many versions they are. */
const bytesOf = (r: Pick<Tx, 'prepare'>, rows: readonly Row[]): number =>
  rows.reduce((n, x) => n + x.bytes, 0) +
  Number(
    r
      .prepare('SELECT ifnull(sum(size), 0) AS n FROM blobs WHERE sha256 IN (SELECT value FROM json_each(?))')
      .get([JSON.stringify(rows.flatMap((x) => x.oldBlob ?? []))])?.['n'],
  );

const WHY_OF: Partial<Record<ErrorCode, Why>> = {
  disk_low: 'no_room',
  permission_missing: 'no_access',
  not_found: 'gone',
  policy_blocked: 'unlike',
  invalid_argument: 'unlike',
};
function whyOf(given: unknown): Why {
  const e = diskError(given);
  return (e instanceof XinuError ? WHY_OF[e.code] : undefined) ?? 'failed';
}

/** Of a target: whether the version before is kept, as it was stated when the change was judged. */
export const saysKept = (target: JsonObject | undefined): boolean => target?.['keepsEarlier'] === true;
