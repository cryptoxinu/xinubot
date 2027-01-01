import { insideQuotes } from '../policy/outside-name.ts';
import type { MoneyLines } from './classify.ts';

/** What an order costs is known from the page alone, so its own lines stand on the sheet of the press. */
export function costOf(money: MoneyLines | undefined): string[] {
  if (money === undefined || money.count === 0) return ['The page names no sum.'];
  const more = money.count - money.said.length;
  return [
    ...money.said.map((l) => `The page says of money: “${insideQuotes(l.replace(/\s+/g, ' ').trim())}”`),
    ...(more > 0 ? [`and ${more} more ${more === 1 ? 'line' : 'lines'} about money. Look at the page.`] : []),
  ];
}
