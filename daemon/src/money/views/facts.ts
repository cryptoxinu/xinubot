import { type WholeCell, type WholeTable, plainName } from '../../documents/query/whole.ts';
import { type Figure, type Mark, currencyIn, dayIn, dayOfText, figureIn, textIn } from './cells.ts';
import headers from './headers.json' with { type: 'json' };

const FACTS = headers.facts;
type Fact = keyof typeof FACTS;

export interface Facts {
  account?: string;
  /** The cell or the words that say of which day it is. How a day is written is found out later. */
  day?: WholeCell | string;
  currency?: string;
  total?: Figure;
  opening?: Figure;
  closing?: Figure & { line: number };
}
export type Line = WholeTable['rows'][number];

export const factOf = (label: string): Fact | undefined => {
  const name = plainName(label);
  return (Object.keys(FACTS) as Fact[]).find((k) => FACTS[k].some((n) => plainName(n) === name));
};
const AS_OF = /^(?:.{0,40}\s)?(?:as of|as at|stand|per|au|al)\s+(.{6,30})$/iu;

const isDayLike = (cell: WholeCell): boolean => ![null, 'bad'].includes(dayIn(cell));

/** What an export says above and below its table: whose it is, of which day, and what it adds up to. */
export function factsIn(lines: readonly Line[], mark: Mark | null): Facts {
  const found: Facts = {};
  const best: Partial<Record<Fact, number>> = {};
  const put = (label: string, cell: WholeCell | undefined, line: number): void => {
    const fact = factOf(label);
    if (fact === undefined || cell === undefined) return;
    // `Account name` says more than the number in the line below it.
    const rank = FACTS[fact].findIndex((n) => plainName(n) === plainName(label));
    if (rank >= (best[fact] ?? Infinity)) return;
    const [text, figure, currency] = [textIn(cell), figureIn(cell, mark), currencyIn(cell)];
    // The names of the columns of another table stand beside each other as a word and its value do.
    if (fact === 'account' && text !== '' && factOf(text) === undefined) found.account = text;
    else if (fact === 'as_of' && isDayLike(cell)) found.day = cell;
    else if (fact === 'currency' && currency !== undefined) found.currency = currency;
    else if ((fact === 'total' || fact === 'opening') && figure !== null && figure !== 'bad')
      found[fact] = figure;
    else if (fact === 'closing' && figure !== null && figure !== 'bad') found.closing = { ...figure, line };
    else return;
    best[fact] = rank;
  };
  for (const { line, cells } of lines) {
    const full = cells.filter((c) => textIn(c) !== '');
    full.forEach((c, i) => {
      const text = textIn(c);
      const [, label, rest] = /^([^:]{2,40}):\s*(\S.*)$/u.exec(text) ?? [];
      if (label !== undefined && rest !== undefined)
        put(label, { value: rest, shown: rest, status: 'ok' }, line);
      else put(text, full[i + 1], line);
      const day = AS_OF.exec(text)?.[1] ?? '';
      if (dayOfText(day) !== null) found.day ??= day;
    });
  }
  return found;
}
