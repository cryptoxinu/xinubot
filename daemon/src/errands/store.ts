import type { ErrandRelease, ErrandSource, ErrandState, ErrandStep, Json, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { sameJson } from '../policy/case.ts';
import type { Row, SqlValue, Tx } from '../store/index.ts';
import type { Earlier, Errand, ErrandPatch, Outcome, Plan, Release } from './types.ts';

const text = (v: SqlValue | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: SqlValue | undefined): number | undefined => (typeof v === 'number' ? v : undefined);
/** Only what is there, so that a field is missing and never undefined. */
const some = <K extends string, V>(key: K, v: V | undefined): { [P in K]?: V } =>
  v === undefined ? {} : ({ [key]: v } as { [P in K]?: V });
const parsed = <T>(v: SqlValue | undefined): T | undefined =>
  typeof v === 'string' ? (JSON.parse(v) as T) : undefined;

function errandOf(row: Row): Errand {
  const is = (k: string): string => String(row[k]);
  return {
    ...{ id: is('id'), space: is('space'), bot: is('bot'), runId: is('run_id'), threadId: is('thread_id') },
    ...{ appKey: is('app_key'), formDigest: is('form_digest'), address: is('address'), origin: is('origin') },
    ...{ purpose: is('purpose'), state: is('state') as ErrandState, step: is('step') as ErrandStep },
    ...{ rev: Number(row['rev']), by: parsed<NonNullable<Errand['by']>>(row['by']) ?? null },
    ...{ plan: JSON.parse(is('plan')) as Plan, proof: JSON.parse(is('proof')) as Errand['proof'] },
    ...{ labels: JSON.parse(is('labels')) as Labels },
    ...{ createdAt: Number(row['created_at']), updatedAt: Number(row['updated_at']) },
    ...some('cardId', text(row['card_id'])),
    ...some('forId', text(row['for_id'])),
    ...some('proposedBy', text(row['proposed_by'])),
    ...some('mandateId', text(row['mandate_id'])),
    ...some('pendingId', text(row['pending_id'])),
    ...some('signedRev', num(row['signed_rev'])),
    ...some('leaseId', text(row['lease_id'])),
    ...some('record', parsed<NonNullable<Errand['record']>>(row['record'])),
    ...some('outcome', parsed<Outcome>(row['outcome'])),
    ...some('reference', text(row['reference'])),
    ...some('pressedAt', num(row['pressed_at'])),
    ...some('pressId', text(row['press_id'])),
    ...some('resolved', text(row['resolved']) as Errand['resolved']),
    ...some('followUpDue', num(row['follow_up_due'])),
  };
}

export const errandsWhere = (r: Reader, where: string, p: readonly SqlValue[] = []): Errand[] =>
  r
    .prepare(`SELECT * FROM errands WHERE ${where}`)
    .all([...p])
    .map(errandOf);
export const findErrand = (r: Reader, id: string): Errand | null =>
  errandsWhere(r, 'id = ?', [id])[0] ?? null;
export function readErrand(r: Reader, id: string): Errand {
  const e = findErrand(r, id);
  if (e === null) throw new XinuError('not_found', 'no such errand');
  return e;
}
/** The errand for a tool of this run: one of another run, bot or space is not there. */
export function errandFor(r: Reader, id: string, who: { runId: string; bot: string; space: string }): Errand {
  const e = findErrand(r, id);
  if (e === null || e.bot !== who.bot || e.space !== who.space || e.runId !== who.runId)
    throw new XinuError('not_found', 'no such errand in this work');
  return e;
}

const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
const columnsOf = (e: Errand): Record<string, SqlValue> => ({
  ...{ id: e.id, space: e.space, bot: e.bot, run_id: e.runId, thread_id: e.threadId },
  ...{ card_id: e.cardId ?? null, app_key: e.appKey, form_digest: e.formDigest, address: e.address },
  ...{ origin: e.origin, purpose: e.purpose, for_id: e.forId ?? null, by: json(e.by) },
  ...{ proposed_by: e.proposedBy ?? null, state: e.state, step: e.step, rev: e.rev },
  ...{ mandate_id: e.mandateId ?? null, pending_id: e.pendingId ?? null, signed_rev: e.signedRev ?? null },
  ...{ lease_id: e.leaseId ?? null, plan: JSON.stringify(e.plan), record: json(e.record) },
  ...{ outcome: json(e.outcome), reference: e.reference ?? null, pressed_at: e.pressedAt ?? null },
  ...{ press_id: e.pressId ?? null, resolved: e.resolved ?? null, follow_up_due: e.followUpDue ?? null },
  ...{ proof: JSON.stringify(e.proof), labels: JSON.stringify(e.labels) },
  ...{ created_at: e.createdAt, updated_at: e.updatedAt },
});
/** As it is stored: without what is undefined. */
const plainJson = (v: object): Json => JSON.parse(JSON.stringify(v)) as Json;
/** Writes the whole row. What a page or a bot wrote goes through the cleaner of the store first. */
export function putErrand(t: Tx, e: Errand): void {
  const row = columnsOf(e);
  const texts = [e.address, e.purpose, e.reference, e.proposedBy];
  const parts = [e.plan, e.record, e.outcome].map((x) => (x === undefined ? null : plainJson(x)));
  const isClean =
    texts.every((v) => v === undefined || t.clean(v, e.threadId) === v) &&
    parts.every((v) => v === null || sameJson(t.cleanJson(v, e.threadId), v));
  if (!isClean) throw new XinuError('invalid_argument', 'a password or a key has no place on a sheet');
  const names = Object.keys(row);
  t.prepare(
    `INSERT INTO errands (${names.join(', ')}) VALUES (${names.map((n) => `:${n}`).join(', ')})
     ON CONFLICT (id) DO UPDATE SET ${names
       .filter((n) => n !== 'id' && n !== 'created_at')
       .map((n) => `${n} = excluded.${n}`)
       .join(', ')}`,
  ).run(row);
}
export function change(t: Tx, id: string, now: number, set: ErrandPatch): Errand {
  // What is always there is never given as undefined, and a column that must have a value says no to it.
  const next = { ...readErrand(t, id), ...set, updatedAt: now } as Errand;
  putErrand(t, next);
  return readErrand(t, id);
}

// -- Lines

export interface LineRow {
  field: string;
  page: number;
  label: string;
  value: string;
  source: ErrandSource;
  state: 'planned' | 'typed' | 'read_back' | 'released';
}
export function putLines(t: Tx, id: string, rev: number, lines: readonly LineRow[], now: number): void {
  const put = t.prepare(
    `INSERT INTO errand_lines (errand_id, rev, field, page, label, value, source, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const l of lines)
    put.run([id, rev, l.field, l.page, l.label, l.value, JSON.stringify(l.source), l.state, now]);
}
export const linesOf = (r: Reader, id: string, rev: number): LineRow[] =>
  r
    .prepare('SELECT * FROM errand_lines WHERE errand_id = ? AND rev = ? ORDER BY page, rowid')
    .all([id, rev])
    .map((row) => ({
      ...{ field: String(row['field']), page: Number(row['page']), label: String(row['label']) },
      ...{ value: String(row['value']), source: JSON.parse(String(row['source'])) as ErrandSource },
      state: row['state'] as LineRow['state'],
    }));
export function markLines(
  t: Tx,
  o: { id: string; rev: number; fields: readonly string[]; state: LineRow['state'] },
): void {
  t.prepare(
    `UPDATE errand_lines SET state = ? WHERE errand_id = ? AND rev = ?
       AND field IN (SELECT value FROM json_each(?))`,
  ).run([o.state, o.id, o.rev, JSON.stringify(o.fields)]);
}

// -- Releases

export const releasesOf = (r: Reader, id: string): Release[] =>
  r
    .prepare('SELECT * FROM errand_releases WHERE errand_id = ? ORDER BY n')
    .all([id])
    .map((row) => ({
      ...{ n: Number(row['n']), rev: Number(row['rev']), kind: row['kind'] as Release['kind'] },
      ...{ page: Number(row['page']), fields: JSON.parse(String(row['fields'])) as Release['fields'] },
      ...some('actionId', text(row['action_id'])),
      ...{ state: row['state'] as Release['state'], at: Number(row['created_at']) },
    }));
/** Before the act, in the transaction that finds that it may be done (rule 18). Answers its number. */
export function planRelease(t: Tx, id: string, x: Omit<Release, 'n' | 'state'>): number {
  const row = t
    .prepare('SELECT ifnull(max(n), 0) + 1 AS n FROM errand_releases WHERE errand_id = ?')
    .get([id]);
  const n = Number(row?.['n']);
  t.prepare(
    `INSERT INTO errand_releases (errand_id, n, rev, kind, page, fields, action_id, state, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'dispatched', ?)`,
  ).run([id, n, x.rev, x.kind, x.page, JSON.stringify(x.fields), x.actionId ?? null, x.at]);
  return n;
}
/**
 * How it ended. What nobody knows stays unknown, also when a late answer comes. `gone`: it is proved that nothing was
 * done, so there was no release.
 */
export function endRelease(t: Tx, id: string, n: number, as: 'done' | 'unknown' | 'gone'): void {
  if (as === 'gone')
    t.prepare("DELETE FROM errand_releases WHERE errand_id = ? AND n = ? AND state = 'dispatched'").run([
      ...[id, n],
    ]);
  else
    t.prepare(
      "UPDATE errand_releases SET state = ? WHERE errand_id = ? AND n = ? AND state = 'dispatched'",
    ).run([as, id, n]);
}
/** What a later round of the same act has typed belongs to its release. */
export function addToRelease(t: Tx, id: string, actionId: string, fields: Record<string, string>): void {
  t.prepare(
    `UPDATE errand_releases SET fields = json_patch(fields, ?)
     WHERE errand_id = ? AND action_id = ? AND state = 'dispatched'`,
  ).run([JSON.stringify(fields), id, actionId]);
}
/** How many times the form was sent on already. */
export const stepsGone = (all: readonly Release[]): number =>
  all.filter((x) => x.kind === 'step' && x.state !== 'planned').length;
export const shownRelease = (x: Release): ErrandRelease => ({
  ...{ n: x.n, kind: x.kind, page: x.page, fields: Object.keys(x.fields).length, state: x.state, at: x.at },
});

// -- What was asked for before

/** 180 days, after which the same request is a new one (rule 25). */
const SAME_FOR_MS = 180 * 24 * 60 * 60_000;
/**
 * Earlier ones with this very request that may have reached the site: one that runs, was taken, or of which nobody knows,
 * however long ago that was. One that never let anything out and has ended counts for nothing.
 */
export function earlierOf(r: Reader, o: { appKey: string; but?: string; now: number }): Earlier[] {
  return errandsWhere(
    r,
    `app_key = ? AND id <> ? AND by IS NOT NULL AND (
       (state = 'unconfirmed' AND resolved IS NULL)
       OR state IN ('running', 'puzzle', 'pressed')
       OR (pressed_at > ? AND (state = 'accepted' OR ifnull(resolved, '') = 'arrived')))
     ORDER BY created_at DESC, id DESC LIMIT 20`,
    [o.appKey, o.but ?? '', o.now - SAME_FOR_MS],
  ).map((e) => ({
    ...{ errandId: e.id, at: e.pressedAt ?? e.createdAt, state: e.state },
    ...some('resolved', e.resolved === undefined ? undefined : e.resolved === 'arrived'),
  }));
}
