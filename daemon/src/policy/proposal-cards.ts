import type { Tx } from '../store/index.ts';

/** The cards that show a proposal end with it, whoever settled it. */
export function settleCards(
  t: Tx,
  proposalId: string,
  state: 'accepted' | 'rejected' | 'lapsed',
  by: string | null,
): void {
  const cards = t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'proposal' AND state = 'open' AND json_extract(body, '$.proposalId') = ?",
    )
    .all([proposalId]);
  for (const card of cards)
    t.updateCard(
      String(card['id']),
      state === 'lapsed' ? { state: 'superseded' } : { state: 'resolved', resolvedBy: by },
    );
}
