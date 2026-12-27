import type { Tx } from '../store/index.ts';

/** The cards that show it and wait. */
export const openCardsOf = (t: Tx, proposalId: string): string[] =>
  t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'proposal' AND state = 'open' AND json_extract(body, '$.proposalId') = ?",
    )
    .all([proposalId])
    .map((card) => String(card['id']));

/** The cards that show a proposal end with it, whoever settled it. */
export function settleCards(
  t: Tx,
  proposalId: string,
  state: 'accepted' | 'rejected' | 'lapsed',
  by: string | null,
): void {
  for (const card of openCardsOf(t, proposalId))
    t.updateCard(card, state === 'lapsed' ? { state: 'superseded' } : { state: 'resolved', resolvedBy: by });
}
