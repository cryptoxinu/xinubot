import type { VaultPlace, VaultUse } from '@xinu/proto';
import type { Row, SqlDriver } from '../../store/index.ts';
import { placeWords } from './elsewhere.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** The newest uses of an item, for its page in the app. */
export function usesOf(r: Reader, item: string, most = 50): VaultUse[] {
  return r
    .prepare(
      `SELECT u.bot, u.place, u.phase, u.outcome, u.created_at, p.state, p.total, p.currency
       FROM vault_uses u LEFT JOIN purchases p ON p.id = u.id
       WHERE u.item_id = ? ORDER BY u.created_at DESC, u.id DESC LIMIT ?`,
    )
    .all([item, most])
    .map((row) => {
      const paid = row['state'] as string | null;
      return {
        ...{ at: Number(row['created_at']), bot: String(row['bot']), end: endOf(row, paid) },
        place: placeWords(JSON.parse(String(row['place'])) as VaultPlace),
        ...(paid === null ? {} : { amount: Number(row['total']), currency: String(row['currency']) }),
      };
    });
}
/** `paid`: where the payment stands, when the use was one. */
function endOf(row: Row, paid: string | null): VaultUse['end'] {
  if (paid === 'paid') return 'done';
  if (paid !== null) return paid === 'failed' || paid === 'released' ? 'not_paid' : 'pending';
  if (row['phase'] !== 'over') return 'pending';
  return row['outcome'] === 'ok' ? 'done' : row['outcome'] === 'unconfirmed' ? 'pending' : 'failed';
}
export const countUses = (r: Reader, item: string): number =>
  Number(r.prepare('SELECT count(*) AS n FROM vault_uses WHERE item_id = ?').get([item])?.['n']);
