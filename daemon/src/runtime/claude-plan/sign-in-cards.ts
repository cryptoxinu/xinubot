/** The cards that ask the owner to sign in at a plan again. A sign-in is lost for its account, and not for one talk. */
import type { Tx } from '../../store/index.ts';

export const openSignInCards = (t: Pick<Tx, 'prepare'>, account: string): string[] =>
  t
    .prepare(
      "SELECT id FROM cards WHERE kind = 'sign_in' AND state = 'open' AND json_extract(body, '$.accountId') = ? ORDER BY id",
    )
    .all([account])
    .map((x) => String(x['id']));

/**
 * Who sees a card in this thread: a talk private to one device reaches only that device; any other reaches its space. So
 * one open card already serves another talk only when both have the same audience — the owner (or the people) who would
 * look there already see it (A1).
 */
const audienceOf = (t: Pick<Tx, 'prepare'>, threadId: string): string => {
  const row = t.prepare('SELECT private_to AS p, space AS s FROM threads WHERE id = ?').get([threadId]);
  const priv = row?.['p'];
  return priv == null ? `space:${String(row?.['s'] ?? '')}` : `device:${String(priv)}`;
};

/**
 * Whether an open sign-in card for this account already reaches the audience of `threadId` — the one who would look there
 * would see it — so a second need in a talk of the SAME audience raises no second card (LN-7). A talk of ANOTHER audience
 * (a shared space where a card raised in a private talk is never seen) still gets its own card, which carries only the
 * account and the plain reason and so tells that talk nothing of the private one (A1).
 */
export function signInCardReaches(t: Pick<Tx, 'prepare'>, account: string, threadId: string): boolean {
  const want = audienceOf(t, threadId);
  for (const id of openSignInCards(t, account)) {
    const row = t.prepare('SELECT thread_id AS th FROM cards WHERE id = ?').get([id]);
    const th = row?.['th'];
    if (th != null && audienceOf(t, String(th)) === want) return true;
  }
  return false;
}

/** Somebody is signed in there, so nobody is asked any more, in whichever talk the card stands. */
export function closeSignInCards(t: Tx, account: string): void {
  for (const id of openSignInCards(t, account)) t.updateCard(id, { state: 'superseded' });
}
