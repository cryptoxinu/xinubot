import type { Action } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import type { Tx } from '../store/index.ts';
import { handleOf, recipientsOf, sendTargetOf } from './case.ts';
import type { Decision, ProposedAction } from './types.ts';

/*
 * The one send that needs no signature although no rule and no grant allows it (R-547, point 6): somebody asks outright
 * whether a person or a program writes to them, and the owner has typed the answer on the card of that question. The card
 * names who gets it. What goes out are those words, once, to those people, from a card that code has made.
 */

/** They ask that the owner sees who gets a message and what it says. They have typed the one for the other. */
const MET: ReadonlySet<string> = new Set([
  ...['floor.first_contact', 'floor.several_people', 'floor.group', 'floor.text', 'floor.same_text'],
  ...['floor.always_ask', 'floor.speaks_of_itself'],
]);

/** Whether what the owner has typed is all that the rules want for it. Everything else is for a signature on its card. */
export function isEnoughSaid(
  d: Pick<Decision, 'answer' | 'rules' | 'earlier' | 'choices'>,
  a: Pick<ProposedAction, 'target' | 'recipients' | 'threadPeople'>,
): boolean {
  if (d.answer === 'allow') return true;
  if (d.answer !== 'ask' || d.earlier.length > 0 || !d.choices.includes('once')) return false;
  return d.rules.every(
    ({ step, ruleId }) => step !== 4 || MET.has(ruleId) || (ruleId === 'floor.other_people' && isInThread(a)),
  );
}
/** An answer to one of several in a thread goes to nobody outside it. */
function isInThread(a: Pick<ProposedAction, 'target' | 'recipients' | 'threadPeople'>): boolean {
  const inIt = new Set((a.threadPeople ?? []).map(handleOf));
  const to = recipientsOf(sendTargetOf(a.target), a.recipients ?? []);
  return to.length > 0 && to.every((p) => inIt.has(p.handle));
}

const refused = (why: string): never => {
  throw new XinuError('approval_mismatch', why);
};
/** That the owner has typed exactly this, for this draft, and that it has not gone yet. */
export function mustBeTyped(t: Tx, a: Action, card: string, payload: Uint8Array): void {
  const row = t
    .prepare(
      `SELECT body ->> 'answer' AS answer, resolved_by,
         EXISTS (SELECT 1 FROM json_each(body, '$.answerRanges') WHERE value ->> 'kind' = 'vault') AS kept
       FROM cards
       WHERE id = ? AND kind = 'question' AND created_by = 'engine' AND state = 'resolved'`,
    )
    .get([card]);
  if (typeof row?.['answer'] !== 'string') return refused('no answer of the owner stands behind this');
  const by = t
    .prepare(`SELECT 1 AS n FROM devices WHERE ${IN_HAND} AND id = ?`)
    .get([row['resolved_by'] ?? null]);
  if (by === undefined)
    throw new XinuError('device_revoked', 'the device on which it was typed is not the owner’s any more');
  // Something of it went to the vault, so it is not what they typed.
  if (row['kept'] !== 0 || row['answer'].trim() !== new TextDecoder().decode(payload))
    return refused('this is not what the owner has typed');
  const draft = t
    .prepare("SELECT 1 AS n FROM drafts WHERE action_id = ? AND context ->> '$.ownAnswer.card' = ?")
    .get([a.id, card]);
  if (draft === undefined) return refused('this is another message than the one that they typed');
  const other = t
    .prepare(
      `SELECT 1 AS n FROM actions WHERE authorised_by = ? AND id <> ? AND state IN ('dispatched', 'confirmed', 'unconfirmed')`,
    )
    .get([`answer:${card}`, a.id]);
  if (other !== undefined) refused('it has gone already');
}
