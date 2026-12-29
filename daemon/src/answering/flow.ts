import type { Reader } from '../engine/rows.ts';
import { readRun } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { readGrant } from '../policy/grants.ts';
import { draftsWhere } from '../policy/mandates/drafts.ts';
import type { Mandates } from '../policy/mandates/index.ts';
import { findMandate, readMandate, termRows } from '../policy/mandates/rows.ts';
import type { Clock } from '../ports.ts';
import { automationsWhere, findAutomation } from '../scheduler/rows.ts';
import type { Automations } from '../scheduler/versions.ts';
import type { Tx } from '../store/index.ts';
import { answeredUnder, forgetAnswered, keepAnswered } from '../voices/answering.ts';
import { type Talk, automationOf, slugOf } from './shape.ts';

export interface FlowParts {
  clock: Clock;
  mandates: () => Pick<Mandates, 'stop'>;
  automations: () => Pick<Automations, 'begin' | 'end'>;
  tools: () => string[];
}

/** The term of its sheet, whatever else the owner has put there. */
function termOf(r: Reader, mandateId: string): { grantId: string; talk: Talk } | null {
  for (const row of termRows(r, mandateId)) {
    const { id, body } = readGrant(row);
    if (body.tool === 'draft_message' && body.operation === 'send' && body.subject.kind === 'conversation')
      return { grantId: id, talk: body.subject };
  }
  return null;
}

/**
 * In the transaction of the owner's signature: the work begins, in the place of whatever the same bot did in this
 * conversation before. One that is signed again goes on as it was, which the scheduler sees to.
 */
export function onSigned(p: FlowParts, t: Tx, mandateId: string): void {
  const now = p.clock.now();
  const found = draftsWhere(t, "mandate_id = ? AND state = 'accepted'", [mandateId]).flatMap((d) => {
    const a = answeredUnder(t, d.id);
    return a === null ? [] : [{ d, a }];
  });
  sweep(t);
  const last = found.at(-1);
  const term = termOf(t, mandateId);
  if (last === undefined || term === null) return;
  const { d, a } = last;
  const { bot, space, purpose } = readMandate(t, mandateId);
  const before = findAutomation(t, { bot, slug: slugOf(term.talk) })?.mandateId ?? null;
  if (before !== null && before !== mandateId && answeredUnder(t, before) !== null)
    p.mandates().stop(t, before);
  keepAnswered(t, mandateId, a, now);
  const asked = d.runId === undefined ? null : readRun(t, d.runId);
  const made = automationOf({
    ...{ mandateId, talk: term.talk, aim: purpose, space, perRunMicro: a.perRunMicro, tools: p.tools() },
  });
  p.automations().begin(
    t,
    made,
    {
      ...{ bot, by: 'bot', labels: d.labels, given: [], provenance: 'user' },
      ...(asked === null ? {} : { runId: asked.id, threadId: asked.threadId }),
    },
    { mandateId, grantId: term.grantId },
  );
}

/** In the transaction that ends its mandate, whoever ended it. One that waits for a new signature stays. */
export function onStop(p: FlowParts, t: Tx, mandateId: string): void {
  if (answeredUnder(t, mandateId) === null || findMandate(t, mandateId)?.state === 'suspended') return;
  forgetAnswered(t, mandateId);
  for (const s of automationsWhere(t, 'mandate_id = ?', [mandateId])) p.automations().end(t, s);
}

/**
 * Once the bot has said that the matter is done, its run is over and nothing of it is on its way any more, the mandate ends.
 * Before that its end would take back the very last answer.
 */
export function settle(
  p: FlowParts,
  t: Tx,
  mandateId: string,
  over: { runId?: string; actionId?: string } = {},
): void {
  if (answeredUnder(t, mandateId)?.done !== true) return;
  const isBusy = t
    .prepare(
      `SELECT 1 FROM runs WHERE mandate = ?1 AND ended_at IS NULL AND id <> ?2
       UNION ALL SELECT 1 FROM actions a JOIN runs r ON r.id = a.run_id
         WHERE r.mandate = ?1 AND a.state IN ('proposed', 'approved', 'dispatched') AND a.id <> ?3 LIMIT 1`,
    )
    .get([mandateId, over.runId ?? '', over.actionId ?? '']);
  if (isBusy === undefined) p.mandates().stop(t, mandateId);
}
export function onRunEnd(p: FlowParts, t: Tx, runId: string): void {
  const { mandate } = readRun(t, runId);
  if (mandate !== undefined) settle(p, t, mandate, { runId });
}
export function onSent(p: FlowParts, t: Tx, a: Action): void {
  if (['proposed', 'approved', 'dispatched'].includes(a.state)) return;
  const { mandate } = readRun(t, a.runId);
  if (mandate !== undefined) settle(p, t, mandate, { actionId: a.id });
}

/** What was kept for a sheet that the owner has put away, or that nobody signs any more. */
export function sweep(t: Tx): void {
  t.prepare(
    `DELETE FROM meta WHERE key GLOB 'answering:prp_*'
       AND substr(key, 11) NOT IN (SELECT id FROM mandate_drafts WHERE state = 'open')`,
  ).run();
}
/** What a stop of the daemon has cut off between the last word and the end. */
export function settleAll(p: FlowParts, t: Tx): void {
  sweep(t);
  const done = t.prepare(
    "SELECT substr(key, 11) AS id FROM meta WHERE key GLOB 'answering:mnd_*' AND value ->> '$.done' = 1",
  );
  for (const { id } of done.all([])) settle(p, t, String(id));
}
