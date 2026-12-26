import type { ClientEntry } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { AuditSink, Clock } from '../ports.ts';
import { restoresIn, stillAwaited } from '../restore/restored.ts';
import type { Tx } from '../store/index.ts';
import { carryOps } from '../store/restore.ts';
import type { LedgerEntry } from './entries.ts';

/** The devices whose own entries were taken since the last restore. */
const MERGED = 'ledger_merged';
const DAY = 24 * 60 * 60_000;
const CODE = 'ledger_from_client';

/** What the clients know of the ledger after a restore (rules 30 and 31). */
export class Clients {
  readonly #p: { clock: Clock; audit: () => AuditSink };
  /** The lines of a device that are not done yet. A restart does them before anything listens. */
  readonly #open = new Map<string, { left: Set<number>; count: number; remaining: string[] }>();

  constructor(p: { clock: Clock; audit: () => AuditSink }) {
    this.#p = p;
  }

  /** Until it has sent what it knows, and that is done, a device that paired after a restore is served nothing else. */
  pending(r: Reader, deviceId: string): boolean {
    if (this.#open.has(deviceId)) return true;
    // A restore revokes every device, so each one that is enrolled was enrolled after it.
    if (!restoresIn(r).some((x) => x.kind === 'restore') || !this.isFirst(r, deviceId)) return false;
    return r.prepare('SELECT kind FROM devices WHERE id = ?').get([deviceId])?.['kind'] !== 'node';
  }

  isFirst(r: Reader, deviceId: string): boolean {
    return !mergedIn(r).includes(deviceId);
  }

  /** The devices of a set without its ledger that have not come back, but for those that the ledger names. */
  awaited(r: Reader, revoked: (deviceId: string) => boolean): string[] {
    return stillAwaited(r, revoked, mergedIn(r));
  }

  entry(e: ClientEntry): LedgerEntry {
    const at = this.#p.clock.now();
    const [first = ''] = e.refs;
    if (e.kind === 'device') return { v: 1, kind: 'device', at, deviceId: e.id, keyIds: e.refs };
    if (e.kind === 'key') return { v: 1, kind: 'key', at, keyId: e.id, deviceId: first, why: 'dropped' };
    const none = { digests: [], gitObjects: [], keepOldSets: false };
    return { v: 1, kind: 'purge', at, tombstoneId: e.id, refs: e.refs, ...none };
  }

  /**
   * Once for each enrolment. What the old daemon had accepted from this device is answered as it was then. `owed`: lines
   * that it knows too, that another one brought, and that are not done yet.
   */
  merge(
    t: Tx,
    deviceId: string,
    taken: readonly { n: number; entry: LedgerEntry }[],
    owed: readonly number[],
  ): void {
    putMeta(t, MERGED, JSON.stringify([...mergedIn(t), deviceId]), this.#p.clock.now());
    carryOps(t, deviceId);
    const left = new Set([...taken.map((x) => x.n), ...owed]);
    if (left.size > 0) this.#open.set(deviceId, { left, count: taken.length, remaining: [] });
    if (taken.length === 0) return;
    this.#p.audit().append(t, {
      kind: 'ledger',
      body: { deviceId, taken: taken.map(({ n, entry }) => ({ n, kind: entry.kind })) },
    });
  }
  /** Its transaction was undone, so it may send them again; the lines stay, and are done. */
  undo(deviceId: string): void {
    this.#open.delete(deviceId);
  }

  /** A line is done, for every device that waits for it. The owner hears of it from the one that brought it. */
  settled(t: Tx, n: number, remaining: readonly string[]): void {
    for (const [deviceId, o] of [...this.#open]) {
      if (!o.left.delete(n)) continue;
      o.remaining.push(...remaining);
      if (o.left.size > 0) continue;
      this.#open.delete(deviceId);
      if (o.count === 0) continue;
      const since = restoresIn(t).at(-1)?.at;
      const what = o.count === 1 ? 'something' : `${o.count} things`;
      const again =
        since === undefined ? '' : ` It was in use again from the restore on ${dayOf(since)} until now.`;
      const files = o.remaining.length;
      const some = files === 1 ? 'One file that holds' : `${files} files that hold`;
      const left = files === 0 ? '' : ` ${some} it could not be cleaned.`;
      putNotice(t, {
        code: CODE,
        text: `A paired device knew of ${what} that you had removed or revoked, and this Mac did not. It is done now.${again}${left}`,
      });
    }
  }

  /** Without the word of this Mac nothing is removed or revoked. The owner hears of it, once a day for each device. */
  unproven(t: Tx, deviceId: string, entries: readonly ClientEntry[]): void {
    const now = this.#p.clock.now();
    const name = String(t.prepare('SELECT name FROM devices WHERE id = ?').get([deviceId])?.['name'] ?? '');
    const text = `“${name}” says that you removed or revoked something, and this Mac cannot confirm that. Nothing was changed. If it was you, do it again there.`;
    const told = t
      .prepare(
        `SELECT 1 FROM cards WHERE kind = 'notice' AND json_extract(body, '$.text') = ? AND created_at > ? LIMIT 1`,
      )
      .get([text, now - DAY]);
    if (told !== undefined) return;
    this.#p.audit().append(t, {
      kind: 'ledger',
      body: { deviceId, unproven: entries.slice(0, 20).map(({ kind, id }) => ({ kind, id })) },
    });
    putNotice(t, { code: CODE, text });
  }
}

/** A restore revokes every device, so whoever was heard before it is heard again. */
export const hearAgain = (t: Tx, now: number): void => putMeta(t, MERGED, null, now);
/** Whom this database still waits for, by its own word alone. */
export const unheardIn = (r: Reader): string[] => stillAwaited(r, () => false, mergedIn(r));
const mergedIn = (r: Reader): string[] => JSON.parse(metaOf(r, MERGED) ?? '[]') as string[];
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
