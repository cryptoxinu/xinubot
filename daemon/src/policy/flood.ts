import { type Reader, actionsWhere, readRun } from '../engine/rows.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { sentByEngine } from '../engine/registry.ts';
import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';

/** Approvals before the owner gets one summary instead (07, section 11). */
const PER_RUN = 10;
const PER_HOUR = 30;
const HOUR_MS = 60 * 60_000;
export const CODE = 'approval_flood';

/** A run by id, or null for all of them within the hour. */
export type Scope = string | null;

const openNotice = (r: Reader, scope: Scope): string | null => {
  const row = r
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
         AND run_id IS ? LIMIT 1`,
    )
    .get([CODE, scope]);
  return row === undefined ? null : String(row['id']);
};

/** Cards made since the owner last acknowledged a summary. Ids sort by time, also within one millisecond. */
function asked(r: Reader, scope: Scope, since: number): number {
  const row = r
    .prepare(
      `SELECT count(*) AS n FROM cards WHERE kind = 'approval' AND (:run IS NULL OR run_id = :run) AND created_at > :since
         AND id > ifnull((SELECT max(id) FROM cards WHERE kind = 'notice' AND state = 'resolved'
           AND resolved_by IS NOT NULL AND json_extract(body, '$.code') = :code AND run_id IS :run), '')`,
    )
    .get({ run: scope, since, code: CODE });
  return Number(row?.['n']);
}

/** Whether another card would be one too many, and for whom: this run, or everything within the hour. */
export function floodOf(r: Reader, runId: string, now: number): { scope: Scope } | null {
  if (openNotice(r, runId) !== null || asked(r, runId, 0) >= PER_RUN) return { scope: runId };
  if (openNotice(r, null) !== null || asked(r, null, now - HOUR_MS) >= PER_HOUR) return { scope: null };
  return null;
}

/** Requests that wait behind a summary, oldest first: proposed, to be asked for, and shown nowhere. */
export const heldActions = (r: Reader, scope: Scope): Action[] =>
  actionsWhere(
    r,
    `state = 'proposed' AND ${scope === null ? '1' : 'run_id = ?'} AND json_extract(decision, '$.answer') = 'ask'
       AND id NOT IN (SELECT action_id FROM cards WHERE action_id IS NOT NULL AND kind = 'approval')
       AND id NOT IN (SELECT action_id FROM drafts WHERE action_id IS NOT NULL)`,
    scope === null ? [] : [scope],
  ).filter((a) => !sentByEngine(a) && (scope !== null || openNotice(r, a.runId) === null));

const words = (n: number): string =>
  n === 0
    ? 'Xinu Bot asked for more approvals than usual and has stopped. None waits now.'
    : `Xinu Bot asked for more approvals than usual and has stopped. ${n} more ${n === 1 ? 'waits' : 'wait'}. OK shows ${n === 1 ? 'it' : 'them'}.`;

/** Counts one more request behind the summary, and makes that summary when there is none. */
export function holdBehind(t: Tx, { scope }: { scope: Scope }, a: Action): string {
  const there = openNotice(t, scope);
  if (there !== null) {
    refresh(t, scope, there);
    return there;
  }
  const run = readRun(t, a.runId);
  const made = putNotice(t, {
    ...{ code: CODE, text: words(heldActions(t, scope).length), actions: ['ack'] },
    threadId: scope === null ? (noticeThread(t) ?? run.threadId) : run.threadId,
    ...(scope === null ? {} : { runId: scope }),
  });
  if (made === null) throw new XinuError('conflict', 'there is no chat to say this in');
  return made;
}

function refresh(t: Tx, scope: Scope, notice: string): void {
  const text = words(heldActions(t, scope).length);
  const body = t.prepare('SELECT body FROM cards WHERE id = ?').get([notice])?.['body'];
  if ((JSON.parse(String(body)) as { text: string }).text !== text)
    t.updateCard(notice, { body: { code: CODE, text, actions: ['ack'] } });
}

/** When a request that waited has ended, the summary counts one less. */
export function recount(t: Tx, runId: string): void {
  for (const scope of [runId, null]) {
    const notice = openNotice(t, scope);
    if (notice !== null) refresh(t, scope, notice);
  }
}

/**
 * Asks for what waited, oldest first, as `ask` does for any action: after as many cards as before, the rest waits
 * behind a new summary. Only an acknowledgement of the owner leads here (rule 13).
 */
export function release(t: Tx, ask: (t: Tx, actionId: string) => unknown): void {
  for (const a of heldActions(t, null)) {
    const waits = openNotice(t, a.runId) ?? openNotice(t, null);
    if (waits === null) ask(t, a.id);
  }
}

/** One notice while a grant's limit is reached. */
export function noteLimit(t: Tx, runId: string, reached: { limit: string } | null): void {
  const there = t
    .prepare(
      "SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = 'grant_limit'",
    )
    .get();
  if (there !== undefined) return;
  const which = reached === null ? '' : ` (${reached.limit})`;
  putNotice(t, {
    ...{ code: 'grant_limit', threadId: readRun(t, runId).threadId },
    text: `A grant has reached its limit${which}, so Xinu Bot asks again for now.`,
  });
}
