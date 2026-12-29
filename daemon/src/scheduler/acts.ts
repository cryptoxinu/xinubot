import { type Reader, actionsWhere } from '../engine/rows.ts';
import type { Action } from '../engine/types.ts';
import { placeOf, toolIn } from '../policy/card-words.ts';
import { sendTargetOf } from '../policy/case.ts';

/** So many sentences stand under a routine. The rest is a number. */
const MOST = 3;
/**
 * What the run, or one below it, has done outside, or may have. The owner's own yes to it makes it no less an act of the
 * run. One that keeps no effect counts as one outside, as it does for the policy.
 */
const OUTSIDE = `run_id IN (SELECT id FROM runs WHERE root_id = ?)
  AND state IN ('dispatched', 'confirmed', 'unconfirmed')
  AND ifnull(facts ->> 'effect', 'external_effect') NOT IN ('read', 'internal_write')`;

export const hasActed = (r: Reader, runId: string): boolean => actionsWhere(r, OUTSIDE, [runId]).length > 0;

/** The same in words of code, from the rows of the acts: what kind, and who gets it. No word of a model is in it. */
export function actsOf(r: Reader, runId: string): string[] {
  const times = new Map<string, number>();
  for (const a of actionsWhere(r, OUTSIDE, [runId])) {
    const line = lineOf(r, a);
    times.set(line, (times.get(line) ?? 0) + 1);
  }
  const all = [...times].map(([line, n]) => (n === 1 ? `${line}.` : `${line}, ${n} times.`));
  const left = all.length - MOST;
  return left <= 0 ? all : [...all.slice(0, MOST), `And ${left} more.`];
}

const SENT = { mail: 'a mail', slack: 'a Slack message', text: 'a text', x: 'a post on X' } as const;

function lineOf(r: Reader, a: Action): string {
  const isSure = a.state === 'confirmed';
  const send = sendTargetOf(a.target);
  const people = placeOf(JSON.stringify(a.target), JSON.stringify(a.facts));
  const said = (as: string): string => (people === undefined ? '' : `${as} ${people}`);
  if (send !== null || a.tool === 'draft_message') {
    // Of one whose content was deleted nobody can say any more what it was.
    const what = send === null ? 'a message' : SENT[send.channel];
    return `${isSure ? 'Sent' : 'May have sent'} ${what}${said(' to')}`;
  }
  // A tool of a server has the one operation `call`, which says nothing.
  const what = a.operation === 'call' ? toolIn(r, a.tool) : `${toolIn(r, a.tool)}, ${a.operation}`;
  return `${isSure ? 'Did' : 'May have done'} something outside: ${what}${said(', for')}`;
}
