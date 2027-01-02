import { Pieces, type Said } from './pieces.ts';
import { type Moment, type Resolved, resolve } from './resolve.ts';
import { EN, type Token, endsOf, longestOf } from './words.ts';

/** Whether one of these phrases is all of it. */
export const isWhole = (all: readonly Token[], phrases: readonly string[]): boolean =>
  endsOf(all, 0, all.length, phrases).includes(all.length);

/** The words between greetings and thanks. */
export function core(all: readonly Token[]): readonly Token[] {
  let [from, to] = [0, all.length];
  const skip = (phrases: readonly string[]): boolean => {
    const next = longestOf(all, from, to, phrases);
    if (next === null || next === to) return false;
    from = next;
    return true;
  };
  while (skip(EN.greet));
  skip(EN.ask);
  while (skip(EN.greet));
  for (let i = from + 1; i < to; i++)
    if (endsOf(all, i, to, EN.polite).includes(to)) {
      to = i;
      i = from;
    }
  return all.slice(from, to);
}

/** The one meaning of all words from `from` to `to`. Null for none, and for two that differ. */
export function meaning(
  all: readonly Token[],
  from: number,
  to: number,
  m: Moment,
  loose = false,
): Resolved | null {
  return from >= to ? null : only(new Pieces(all, to).readAll(from, { loose }), m);
}
export function only(said: readonly Said[], m: Moment): Resolved | null {
  const found = new Map<string, Resolved>();
  for (const s of said) {
    const r = resolve(s, m);
    if (r !== null) found.set(JSON.stringify(r.when), r);
  }
  const [one, ...more] = found.values();
  return one === undefined || more.length > 0 ? null : one;
}
