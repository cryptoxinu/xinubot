import { readAction } from '../engine/rows.ts';
import type { ActionStates } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Tx } from '../store/index.ts';
import type { Drafts } from '../voices/drafts.ts';
import { SEND } from './facts.ts';
import type { DraftStates } from './states.ts';

/**
 * At a start: a send that no draft stands behind is over, a draft that missed a move of the send behind it is set by it, and one whose outcome nobody knows gets a
 * card again on which the owner can settle it (rule 35).
 */
export function repairDrafts(
  t: Tx,
  o: {
    drafts: Drafts;
    follow: DraftStates;
    states: Pick<ActionStates, 'supersede'>;
    newId: ReturnType<typeof idMaker>;
  },
): number {
  let repaired = 0;
  const alone = t.prepare(
    `SELECT id FROM actions a WHERE tool = ? AND operation = ? AND state = 'proposed'
       AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.action_id = a.id) ORDER BY id`,
  );
  for (const { id } of alone.all([SEND.tool, SEND.operation])) {
    o.states.supersede(t, String(id), 'replaced');
    repaired++;
  }
  const linked = t.prepare(
    `SELECT d.id, d.action_id FROM drafts d JOIN actions a ON a.id = d.action_id
     WHERE d.state IN ('open', 'prepared', 'sending') AND d.text_blob NOT LIKE 'purged:%' ORDER BY d.id`,
  );
  for (const row of linked.all()) {
    const d = o.drafts.read(t, String(row['id']));
    if (o.drafts.stateOf(t, d) === d.state) continue;
    o.follow.follow(t, readAction(t, String(row['action_id'])));
    repaired++;
  }
  const without = t.prepare(
    `SELECT d.id FROM drafts d JOIN cards c ON c.id = d.card_id
     WHERE d.state = 'sending' AND c.state <> 'open' AND d.text_blob NOT LIKE 'purged:%' ORDER BY d.id`,
  );
  for (const { id } of without.all()) {
    const d = o.drafts.read(t, String(id));
    if (d.actionId === null) throw new XinuError('conflict', 'a draft is on its way without a send');
    o.drafts.save(t, { ...d, cardId: o.newId('crd') });
    repaired++;
  }
  return repaired;
}
