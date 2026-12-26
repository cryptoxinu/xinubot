/** The cards that ask the owner to sign in at a plan again. A sign-in is lost for its account, and not for one talk. */
import type { Tx } from '../../store/index.ts';

export const openSignInCards = (t: Pick<Tx, 'prepare'>, account: string): string[] =>
  t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open' AND json_extract(body, '$.accountId') = ? ORDER BY id",
    )
    .all([account])
    .map((x) => String(x['id']));

/** Somebody is signed in there, so nobody is asked any more, in whichever talk the card stands. */
export function closeSignInCards(t: Tx, account: string): void {
  for (const id of openSignInCards(t, account)) t.updateCard(id, { state: 'superseded' });
}
