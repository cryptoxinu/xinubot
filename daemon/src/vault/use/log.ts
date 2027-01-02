import type { VaultPlace, VaultUse, VaultUseEnd } from '@xinu/proto';
import type { Row, SqlDriver } from '../../store/index.ts';
import { placeWords } from './elsewhere.ts';
import { REFUSED } from './rows.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

const MOST_SHOWN = 100;
const MOST_LETTERS = 2048;
/** Something of the item was given out, whatever came of it. */
const GIVEN = `u.item_id = ? AND u.phase <> 'asked' AND ifnull(u.outcome, '') <> '${REFUSED}'`;
/** It went out, and nobody has seen that it worked. */
const NOT_KNOWN: readonly unknown[] = ['unconfirmed', 'to_confirm', 'needs_code'];
/** Where a payment stands, when the use was one. What was begun and not pressed yet is still open. */
const OF_PAYMENT: Readonly<Record<string, VaultUseEnd>> = {
  ...{ paid: 'done', failed: 'not_paid', released: 'not_paid', unknown: 'not_known' },
};

function endOf({ phase, outcome, state }: Row): VaultUseEnd {
  if (state !== null) return OF_PAYMENT[String(state)] ?? 'pending';
  if (phase !== 'over') return 'pending';
  if (outcome === 'ok') return 'done';
  return NOT_KNOWN.includes(outcome) ? 'not_known' : 'failed';
}

/**
 * What bots did with an item. `uses` counts all of it. The log has where and by whom, the newest first, without what was
 * done in a talk that this device does not see, and without a line of which a purge took the place.
 */
export function usesOf(
  r: Reader,
  item: string,
  shows: (threadId: string) => boolean,
): { uses: number; log: VaultUse[] } {
  const count = r.prepare(`SELECT count(*) AS n FROM vault_uses u WHERE ${GIVEN}`).get([item])?.['n'];
  const log = r
    .prepare(
      `SELECT u.bot, u.place, u.phase, u.outcome, u.created_at, q.thread_id, p.state, p.total, p.currency
       FROM vault_uses u JOIN runs q ON q.id = u.run_id LEFT JOIN purchases p ON p.id = u.id
       WHERE ${GIVEN} AND u.place <> '{}'
       ORDER BY u.created_at DESC, u.rowid DESC LIMIT ${MOST_SHOWN}`,
    )
    .all([item])
    .filter((row) => shows(String(row['thread_id'])))
    .map((row) => ({
      ...{ at: Number(row['created_at']), bot: String(row['bot']), end: endOf(row) },
      place: placeWords(JSON.parse(String(row['place'])) as VaultPlace).slice(0, MOST_LETTERS),
      ...(row['state'] === null ? {} : { amount: Number(row['total']), currency: String(row['currency']) }),
    }));
  return { uses: Number(count), log };
}
