import type { ExportLocks, ExportState, LeftOut } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { OLD_CHAT } from '../memory/old-chats.ts';
import type { Tx } from '../store/index.ts';
import type { Row } from '../store/driver.ts';
import { FACTS_WITH_HOME, HOME_SPACE } from './provenance.ts';

/** What stands in `exports` of one of them. */
export interface ExportRow {
  id: string;
  space: string;
  deviceId: string;
  locks: ExportLocks;
  state: ExportState['state'];
  why: NonNullable<ExportState['why']> | null;
  again: number;
  size: number | null;
  sha256: string | null;
  short: number | null;
  leftOut: LeftOut[];
  at: number;
}
export type Why = NonNullable<ExportRow['why']>;

const orNull = <T>(v: unknown, as: (v: unknown) => T): T | null =>
  v === null || v === undefined ? null : as(v);
const rowOf = (x: Row): ExportRow => ({
  ...{ id: String(x['id']), space: String(x['space']), deviceId: String(x['device_id']) },
  locks: JSON.parse(String(x['locks'])) as ExportLocks,
  state: String(x['state']) as ExportRow['state'],
  why: orNull(x['why'], (v) => String(v) as Why),
  again: Number(x['again']),
  size: orNull(x['size'], Number),
  sha256: orNull(x['sha256'], String),
  short: orNull(x['short'], Number),
  leftOut: JSON.parse(String(x['left_out'])) as LeftOut[],
  at: Number(x['created_at']),
});

/** The one that is not over. There is one at most. */
export function openExportIn(r: Reader): ExportRow | null {
  const row = r.prepare("SELECT * FROM exports WHERE state IN ('waiting', 'making', 'ready')").get();
  return row === undefined ? null : rowOf(row);
}
export function exportById(r: Reader, id: string): ExportRow | null {
  const row = r.prepare('SELECT * FROM exports WHERE id = ?').get([id]);
  return row === undefined ? null : rowOf(row);
}
/** What this device has asked for, the newest first. */
export const exportsOf = (r: Reader, deviceId: string): ExportRow[] =>
  r
    .prepare('SELECT * FROM exports WHERE device_id = ? ORDER BY created_at DESC, id DESC LIMIT 10')
    .all([deviceId])
    .map(rowOf);
export function addExport(
  t: Tx,
  e: { id: string; space: string; deviceId: string; locks: ExportLocks; at: number },
): void {
  t.prepare(
    "INSERT INTO exports (id, space, device_id, locks, state, created_at) VALUES (?, ?, ?, ?, 'waiting', ?)",
  ).run([e.id, e.space, e.deviceId, JSON.stringify(e.locks), e.at]);
  sayExport(t, e.id);
}

/** What a device sees of it. `done`: of a hundred, while it is made. */
export const stateOf = (e: ExportRow, done?: number): ExportState => ({
  ...{ id: e.id, space: e.space, at: e.at, state: e.state, leftOut: e.leftOut },
  ...(done === undefined ? {} : { done }),
  ...(e.size === null ? {} : { size: e.size }),
  ...(e.sha256 === null ? {} : { sha256: e.sha256 }),
  ...(e.why === null ? {} : { why: e.why }),
  ...(e.short === null ? {} : { short: e.short }),
});
function sayExport(t: Tx, id: string): void {
  const row = exportById(t, id);
  if (row !== null) t.append({ type: 'export.state', payload: stateOf(row) });
}

/** From the start: nothing of what was made before counts. */
export function waitAgain(t: Tx, id: string, counts: boolean): void {
  t.prepare(
    `UPDATE exports SET state = 'waiting', again = again + ?, taken_at = NULL, size = NULL, sha256 = NULL,
       left_out = '[]' WHERE id = ?`,
  ).run([counts ? 1 : 0, id]);
  sayExport(t, id);
}
export function nowMaking(t: Tx, id: string): void {
  t.prepare("UPDATE exports SET state = 'making' WHERE id = ?").run([id]);
  sayExport(t, id);
}
export function nowReady(
  t: Tx,
  id: string,
  made: { takenAt: number; size: number; sha256: string; leftOut: LeftOut[] },
): void {
  t.prepare(
    "UPDATE exports SET state = 'ready', taken_at = ?, size = ?, sha256 = ?, left_out = ? WHERE id = ?",
  ).run([made.takenAt, made.size, made.sha256, JSON.stringify(made.leftOut), id]);
  sayExport(t, id);
}
export function endExport(
  t: Tx,
  id: string,
  end: { state: 'saved' | 'stopped' | 'failed'; why?: Why; short?: number },
  now: number,
): void {
  t.prepare('UPDATE exports SET state = ?, why = ?, short = ?, ended_at = ? WHERE id = ?').run([
    ...[end.state, end.why ?? null, end.short ?? null, now, id],
  ]);
  sayExport(t, id);
}
/** In a restore: the device that signed has ended, and nothing goes out before the owner has read what changed (E12). */
export function endForRestore(t: Tx, now: number): void {
  const open = openExportIn(t);
  if (open !== null) endExport(t, open.id, { state: 'stopped', why: 'restored' }, now);
}

/** Changes with each purge and with each thing that is forgotten or brought back. */
export function forgottenMark(r: Reader): string {
  const row = r
    .prepare(
      'SELECT count(*) AS n, ifnull(max(rowid), 0) AS last, ifnull(sum(length(match)), 0) AS size FROM tombstones',
    )
    .get();
  return [row?.['n'], row?.['last'], row?.['size']].join();
}

/**
 * The moments of the saved exports that can hold one of these: of its own space, and taken after it came. Asked before
 * the rows go (E8).
 */
export function exportsWith(r: Reader, refs: readonly string[]): number[] {
  return r
    .prepare(
      `WITH named AS (SELECT value AS id FROM json_each(?)),
       things AS (
         SELECT space, created_at FROM threads WHERE id IN named
         UNION ALL SELECT t.space, m.created_at FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id IN named
         UNION ALL SELECT space, created_at FROM imported_chats
           WHERE text <> '' AND (id IN named OR import_id IN named OR chat IN (
             SELECT substr(id, ${OLD_CHAT.length + 1}) FROM named WHERE substr(id, 1, ${OLD_CHAT.length}) = '${OLD_CHAT}'
           ))
         UNION ALL SELECT t.space, c.created_at FROM cards c JOIN threads t ON t.id = c.thread_id WHERE c.id IN named
         UNION ALL SELECT ifnull(home, ?), created_at FROM (${FACTS_WITH_HOME}) WHERE id IN named
         UNION ALL SELECT space, created_at FROM entities WHERE id IN named
         UNION ALL SELECT space, created_at FROM records WHERE id IN named
         UNION ALL SELECT space, created_at FROM wiki_pages WHERE id IN named
         UNION ALL SELECT p.space, l.created_at FROM wiki_lines l JOIN wiki_pages p ON p.id = l.page_id WHERE l.id IN named
       )
       SELECT DISTINCT taken_at FROM exports e WHERE state = 'saved' AND EXISTS (
         SELECT 1 FROM things x WHERE x.created_at <= e.taken_at AND x.space = e.space
       ) ORDER BY taken_at`,
    )
    .all([JSON.stringify(refs), HOME_SPACE])
    .map((e) => Number(e['taken_at']));
}
