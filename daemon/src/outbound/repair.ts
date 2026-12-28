import { isDeepStrictEqual } from 'node:util';
import type { DraftCard } from '@xinu/proto';
import { readAction } from '../engine/rows.ts';
import type { ActionStates } from '../engine/types.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Row, Tx } from '../store/index.ts';
import { sendingOf } from '../voices/card.ts';
import type { Drafts } from '../voices/drafts.ts';
import { putNameless } from '../voices/nameless.ts';
import type { Draft } from '../voices/types.ts';
import { SEND } from './facts.ts';
import type { DraftStates } from './states.ts';

export interface RepairParts {
  log: Logger;
  drafts: Drafts;
  follow: DraftStates;
  states: Pick<ActionStates, 'supersede'>;
  newId: ReturnType<typeof idMaker>;
}

/**
 * At a start: a send that no draft stands behind is over, a draft that missed a move of the send behind it is set by it, a
 * card that does not say what the send is doing says it again, and a send whose outcome nobody knows gets a card again on
 * which the owner can settle it (rule 35). One that cannot be put right is written down and keeps none of the others.
 */
export function repairDrafts(t: Tx, o: RepairParts): number {
  let repaired = 0;
  const each = (sql: string, params: string[], fix: (row: Row, id: string) => boolean): void => {
    for (const row of t.prepare(sql).all(params)) {
      const id = String(row['id']);
      try {
        if (t.savepoint(() => fix(row, id))) repaired++;
      } catch (e) {
        o.log.error('outbound.repair', e, { id });
      }
    }
  };
  each(
    `SELECT id FROM actions a WHERE tool = ? AND operation = ? AND state = 'proposed'
       AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.action_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM send_series s JOIN drafts d ON d.id = s.draft_id
         JOIN send_series now ON now.action_id = d.action_id
         WHERE s.action_id = a.id AND now.series_id = s.series_id) ORDER BY id`,
    [SEND.tool, SEND.operation],
    (_, id) => {
      o.states.supersede(t, id, 'replaced');
      return true;
    },
  );
  each(
    `SELECT d.id, c.state AS card, c.body FROM drafts d JOIN actions a ON a.id = d.action_id JOIN cards c ON c.id = d.card_id
     WHERE d.state IN ('open', 'prepared', 'sending') AND d.text_blob NOT LIKE 'purged:%' ORDER BY d.id`,
    [],
    (row, id) => {
      const d = o.drafts.read(t, id);
      if (d.actionId !== null && o.drafts.stateOf(t, d) !== d.state)
        o.follow.follow(t, readAction(t, d.actionId));
      else if (row['card'] === 'open' && !saysSo(t, d, JSON.parse(String(row['body'])) as DraftCard))
        o.drafts.save(t, d);
      else return false;
      return true;
    },
  );
  each(
    `SELECT d.id FROM drafts d JOIN cards c ON c.id = d.card_id
     WHERE d.state IN ('sending', 'handed_off') AND c.state <> 'open' AND d.text_blob NOT LIKE 'purged:%' ORDER BY d.id`,
    [],
    (_, id) => {
      const d = o.drafts.read(t, id);
      if (d.state === 'sending' && d.actionId === null)
        throw new XinuError('conflict', 'a draft is on its way without a send');
      o.drafts.save(t, { ...d, cardId: o.newId('crd') });
      return true;
    },
  );
  // Its words are deleted, and what became of it is known: neither it nor its card may go on asking.
  each(
    `SELECT d.id, a.id AS action FROM drafts d JOIN actions a ON a.id = d.action_id
     WHERE d.text_blob LIKE 'purged:%' AND d.state IN ('open', 'prepared', 'sending')
       AND a.state IN ('confirmed', 'refused', 'failed', 'expired', 'superseded') ORDER BY d.id`,
    [],
    (row) => {
      o.follow.follow(t, readAction(t, String(row['action'])));
      return true;
    },
  );
  each(
    `SELECT d.id, a.id AS action, ifnull(a.dispatched_at, a.created_at) AS at FROM drafts d
     JOIN actions a ON a.id = d.action_id LEFT JOIN cards c ON c.id = d.card_id
     WHERE d.text_blob LIKE 'purged:%' AND a.state = 'unconfirmed' AND ifnull(c.state, '') <> 'open' ORDER BY d.id`,
    [],
    (row, id) => {
      const when = { at: Number(row['at']), zone: ownerZone(t) };
      putNameless(t, { id, cardId: o.newId('crd'), actionId: String(row['action']), ...when });
      return true;
    },
  );
  return repaired;
}

/** Two moves of a send can leave the draft in one state, and only the card tells them apart. */
function saysSo(t: Tx, d: Draft, card: DraftCard): boolean {
  const { undoUntil, held, settles } = sendingOf(t, d);
  return isDeepStrictEqual(
    [card.state, card.actionId, card.undoUntil, card.held, card.settles],
    [d.state, d.actionId ?? undefined, undoUntil, held, settles],
  );
}
