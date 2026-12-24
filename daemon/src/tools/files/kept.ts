import type { JsonObject, Labels } from '@xinu/proto';
import { defineFaultPoints, faultAt } from '../../engine/fault.ts';
import { putNotice } from '../../engine/health.ts';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { Clock } from '../../ports.ts';
import { type BlobStore, type Store, type Tx, openOf } from '../../store/index.ts';
import type { Folders } from '../paths/folders.ts';
import type { PathGuard } from '../paths/guard.ts';
import { sha256 } from './hash.ts';
import { present, replaceFile } from './safe-write.ts';
import type { ToTrash } from './trash.ts';

FAULT: defineFaultPoints('L42a', ['kept_before_row', 'kept_after_row']);

/** How long the version before is kept (R-155). */
export const KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;
/** The notice with Undo, and the one that says how it went. */
export const CHANGED = 'files_changed';
export const PUT_BACK = 'files_put_back';
/** So many files a notice names. */
const NAMED = 5;

export interface Replacement {
  runId: string;
  space: string;
  folderId: string;
  /** The real path. */
  path: string;
  /** What stands there, or null for nothing. */
  old: { data: Uint8Array; sha256: string } | null;
  next: Uint8Array;
}
type State = 'kept' | 'written' | 'undo' | 'undone' | 'left';
interface Row {
  id: number;
  runId: string;
  folderId: string;
  path: string;
  oldBlob: string | null;
  newDigest: string;
  cardId: string | null;
  state: State;
}
const rowOf = (r: Record<string, unknown>): Row => ({
  ...{ id: Number(r['id']), runId: String(r['run_id']), folderId: String(r['folder_id']) },
  ...{ path: String(r['path']), oldBlob: r['old_blob'] as string | null, newDigest: String(r['new_digest']) },
  ...{ cardId: r['card_id'] as string | null, state: r['state'] as State },
});

export interface KeeperParts {
  store: () => Store;
  blobs: () => BlobStore;
  clock: Clock;
  log: Logger;
  folders: Pick<Folders, 'list'>;
  guard: Pick<PathGuard, 'resolve'>;
  toTrash: ToTrash;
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

  async replace(c: Replacement): Promise<void> {
    FAULT: await faultAt('kept_before_row');
    const row = this.#p.store().tx((t) => this.#keep(t, c));
    this.#busy.add(row.id);
    try {
      FAULT: await faultAt('kept_after_row');
      try {
        await replaceFile(c.path, c.next, { old: c.old?.sha256 ?? null, folders: true });
      } catch (e) {
        await this.#look(row);
        throw e;
      }
      // The file is written, so nothing here may say that it was not. The next look finds what is missing.
      await this.#look(row);
    } finally {
      this.#busy.delete(row.id);
    }
  }

  #keep(t: Tx, c: Replacement): Row {
    // By these labels nothing that comes back out of here is ever more trusted than the folder is (rule 7).
    const labels = labelsIn(c.folderId, c.space);
    const now = this.#p.clock.now();
    const old = c.old === null ? null : this.#p.blobs().putIn(t, c.old.data, { ...ABOUT, labels }).sha256;
    if (old !== null) this.#p.blobs().addRef(t, old);
    const row = t
      .prepare(
        `INSERT INTO kept_files (run_id, folder_id, path, old_blob, new_digest, not_after, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'kept', ?) RETURNING *`,
      )
      .get([c.runId, c.folderId, c.path, old, sha256(c.next), now + KEPT_DAYS * DAY_MS, now]);
    if (row === undefined) throw new XinuError('tool_failed', 'the version before could not be kept');
    return rowOf(row);
  }

  /** What became of a file that was to be written: the file itself says it. */
  async #look(row: Row): Promise<void> {
    try {
      const now = await this.#digestAt(row);
      this.#p.store().tx((t) => {
        if (now === row.newDigest) this.#tell(t, row);
        else if (now === row.oldBlob) this.#drop(t, row);
        else setState(t, row, 'left');
      });
    } catch (e) {
      this.#p.log.error('files.kept', e, { run: row.runId });
    }
  }

  /** The digest of what stands there, null for nothing, and undefined where the bots of this space have no way in. */
  async #digestAt(row: Row): Promise<string | null | undefined> {
    if (!this.#isOpen(row)) return undefined;
    try {
      return (await present(row.path))?.sha256 ?? null;
    } catch (e) {
      if (e instanceof XinuError) return undefined;
      throw e;
    }
  }

  /** Whether the folder is open for writing now, and the path still leads where it led. */
  #isOpen(row: Row): boolean {
    try {
      const at = this.#p.guard.resolve(row.path, row.runId);
      return at.real === row.path && at.zone === 'folder_write' && at.folderId === row.folderId;
    } catch (e) {
      if (e instanceof XinuError) return false;
      throw e;
    }
  }

  /** One notice for each run, written again with each file. After the owner has answered it, a new one begins. */
  #tell(t: Tx, row: Row): void {
    const run = t.prepare('SELECT thread_id, space FROM runs WHERE id = ?').get([row.runId]);
    if (run === undefined) throw new XinuError('not_found', 'the run is gone');
    const labels = labelsIn(row.folderId, String(run['space']));
    const open = t
      .prepare(
        `SELECT id FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'
           AND json_extract(body, '$.code') = ?`,
      )
      .get([row.runId, CHANGED]);
    const there = open === undefined ? [] : rowsOfCard(t, String(open['id']));
    const body = { code: CHANGED, text: this.#changed([...there, row]), actions: ['undo', 'ack'] as const };
    let cardId: string | null;
    if (open === undefined)
      cardId = putNotice(t, {
        ...{ ...body, actions: [...body.actions], labels, runId: row.runId },
        threadId: String(run['thread_id']),
      });
    else {
      cardId = String(open['id']);
      t.updateCard(cardId, { body: { ...body, actions: [...body.actions] }, labels });
    }
    t.prepare("UPDATE kept_files SET state = 'written', card_id = ? WHERE id = ?").run([cardId, row.id]);
  }

  #changed(rows: readonly Row[]): string {
    const made = new Set(rows.filter((r) => r.oldBlob === null).map((r) => r.path));
    const edited = rows.filter((r) => !made.has(r.path));
    return [
      ...(edited.length === 0 ? [] : [`Changed ${this.#names(edited)}.`]),
      ...(made.size === 0 ? [] : [`Made ${this.#names(rows.filter((r) => made.has(r.path)))}.`]),
      `Undo puts back what was there before. It is kept for ${KEPT_DAYS} days.`,
    ].join(' ');
  }

  /** The files by the name that the owner gave their folder. */
  #names(rows: readonly Row[]): string {
    const folders = this.#p.folders.list();
    const names = [...new Map(rows.map((r) => [r.path, r])).values()].map(({ path, folderId }) => {
      const folder = folders.find((f) => f.id === folderId);
      return visible(folder === undefined ? path : `${folder.label}${path.slice(folder.path.length)}`);
    });
    const more = names.length - NAMED;
    return more > 0 ? `${names.slice(0, NAMED).join(', ')} and ${more} more` : names.join(', ');
  }

  /** The button of the notice. The files follow once its transaction has committed. */
  undo(t: Tx, cardId: string): void {
    const asked = t
      .prepare(
        "UPDATE kept_files SET state = 'undo' WHERE card_id = ? AND state = 'written' AND not_after > ?",
      )
      .run([cardId, this.#p.clock.now()]);
    if (asked.changes === 0) throw new XinuError('not_found', 'the versions before are not kept any more');
    openOf(t).afterCommit.push(() => void this.resume());
  }

  /**
   * Goes on with what a stop or a crash left open: files that were written and not yet told of, and those to put back.
   * It never throws.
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
    for (const row of this.#inState('kept'))
      if (!this.#busy.has(row.id) && !this.#stopping) await this.#look(row);
    const cards = new Set(this.#inState('undo').map((r) => r.cardId));
    for (const cardId of cards) if (cardId !== null && !this.#stopping) await this.#putBack(cardId);
  }

  #inState(state: State): Row[] {
    return this.#p
      .store()
      .readTx((r) =>
        r.prepare('SELECT * FROM kept_files WHERE state = ? ORDER BY id').all([state]).map(rowOf),
      );
  }

  /** The last change first, so that a file changed twice goes back through both. */
  async #putBack(cardId: string): Promise<void> {
    for (const row of this.#inState('undo')
      .filter((r) => r.cardId === cardId)
      .toReversed()) {
      if (this.#stopping) return;
      const state = await this.#restore(row).catch((e: unknown): State => {
        this.#p.log.error('files.put_back', e, { run: row.runId });
        return 'left';
      });
      this.#p.store().tx((t) => setState(t, row, state));
    }
    this.#p.store().tx((t) => {
      const rows = rowsOfCard(t, cardId);
      const [left, back] = [rows.filter((r) => r.state === 'left'), rows.filter((r) => r.state === 'undone')];
      const names = new Set(left.map((r) => r.path));
      const whole = back.filter((r) => !names.has(r.path));
      const run = t
        .prepare('SELECT c.thread_id, c.labels, c.run_id FROM cards c WHERE c.id = ?')
        .get([cardId]);
      if (run === undefined) return;
      putNotice(t, {
        code: PUT_BACK,
        text: [
          ...(whole.length === 0 ? [] : [`As before: ${this.#names(whole)}.`]),
          ...(left.length === 0
            ? []
            : [
                `Left as it is: ${this.#names(left)}. It was changed since, or its folder is not open for writing now.`,
              ]),
        ].join(' '),
        ...{ threadId: String(run['thread_id']), runId: String(run['run_id']) },
        labels: JSON.parse(String(run['labels'])) as Labels,
      });
    });
  }

  /** Puts one file back, if it is still what the bot wrote. Twice does no harm: a crash can come in between. */
  async #restore(row: Row): Promise<State> {
    const now = await this.#digestAt(row);
    if (now === row.newDigest) {
      if (row.oldBlob === null) await this.#p.toTrash(row.path, new AbortController().signal);
      else await replaceFile(row.path, await this.#bytes(row.oldBlob), { old: row.newDigest });
      return 'undone';
    }
    return now === row.oldBlob ? 'undone' : 'left';
  }

  async #bytes(blob: string): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    for await (const part of this.#p.blobs().open(blob)) parts.push(part);
    return Buffer.concat(parts);
  }

  /** Lets go of what is older than the owner was promised, and of the notices that nothing stands behind any more. */
  expire(t: Tx): void {
    const old = t
      .prepare('SELECT * FROM kept_files WHERE not_after <= ?')
      .all([this.#p.clock.now()])
      .map(rowOf)
      .filter((r) => !this.#busy.has(r.id));
    for (const row of old) this.#drop(t, row);
    const cards = new Set(old.map((r) => r.cardId).filter((id) => id !== null));
    for (const id of cards) {
      const isOpen = t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'").get([id]);
      if (isOpen !== undefined && rowsOfCard(t, id).length === 0)
        t.updateCard(id, { state: 'resolved', resolvedBy: null });
    }
  }

  #drop(t: Tx, row: Row): void {
    t.prepare('DELETE FROM kept_files WHERE id = ?').run([row.id]);
    if (row.oldBlob !== null) this.#p.blobs().dropRef(t, row.oldBlob);
  }
}

const ABOUT = { mediaType: 'application/octet-stream', origin: 'untrusted' } as const;
const labelsIn = (folderId: string, space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [`folder:${folderId}`] },
});
const rowsOfCard = (t: Tx, cardId: string): Row[] =>
  t.prepare('SELECT * FROM kept_files WHERE card_id = ? ORDER BY id').all([cardId]).map(rowOf);
const setState = (t: Tx, { id }: Row, state: State): void => {
  t.prepare('UPDATE kept_files SET state = ? WHERE id = ?').run([state, id]);
};

/** Of a target: whether the version before is kept, as it was stated when the change was judged. */
export const saysKept = (target: JsonObject | undefined): boolean => target?.['keepsEarlier'] === true;
