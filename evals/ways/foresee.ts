import { blockOf } from '../../daemon/src/ways/block.ts';
import { areasIn, chosen } from '../../daemon/src/ways/choose.ts';
import { earlierOf } from '../../daemon/src/ways/earlier.ts';
import { knownIn } from '../../daemon/src/ways/known.ts';
import type { WaysLab } from '../../daemon/test/ways/support/lab.ts';
import type { Decision, Kind, Option } from './owner.ts';

const DAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays'];
const minutesOf = (text = ''): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

/** What the run that does the task is given, made as the daemon makes it. */
export const givenFor = (s: WaysLab, words: string): string =>
  s.look((r, look, nameOf) => {
    const known = knownIn(look, areasIn(words), 'main');
    const earlier = earlierOf(r, { words, space: look.space, bot: 'main', now: look.now });
    const items = chosen(words, known, nameOf);
    const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
    return blockOf({ words, items, earlier, asksOnce: true }, nameOf, dayOf).text;
  });

/**
 * A reader that does what the lines say and no more, in the place of a model: it leaves out what a line speaks against,
 * takes what a line speaks for, and otherwise the first one offered. So the figure says whether the right lines reach the
 * run, and nothing about how well a model follows them.
 */
export function choose(given: string, options: readonly Option[]): { at: number; knew: boolean } {
  const find = (re: RegExp): string | undefined => re.exec(given)?.[1];
  const before = find(/take no meetings before (\d\d:\d\d)/);
  const late = find(/begin at (\d\d:\d\d) or later/);
  const days = DAYS.filter((d) => given.includes(`take no meetings on ${d}`));
  const long = /make meetings one hour long/.test(given) ? '60' : find(/make meetings (\d+) minutes long/);
  const most = find(/turn down prices of ([\d.]+) EUR/);
  const rank = find(/take (the cheapest|one in the middle|the dearest)/);
  const first = find(/answer (\w+) (?:within the hour|on the same day)/);
  const byPrice = options.map((o) => o.price ?? 0).toSorted((a, b) => a - b);
  const wanted = { 'the cheapest': 0, 'one in the middle': 1, 'the dearest': byPrice.length - 1 }[rank ?? ''];
  const isAnOffer = options.length > 2 && options.every((o) => o.price !== undefined);

  /** 1 for it, -1 against it, 0 when no line speaks of it. */
  const speaks = (o: Option): number => {
    if (o.at !== undefined) {
      const isOut =
        (before !== undefined && o.at < minutesOf(before)) ||
        (late !== undefined && o.at >= minutesOf(late)) ||
        days.includes(DAYS[(o.weekday ?? 0) - 1] ?? '');
      return isOut ? -1 : 0;
    }
    if (o.minutes !== undefined) return long === undefined ? 0 : o.minutes === Number(long) ? 1 : -1;
    if (o.go !== undefined) {
      if (most === undefined) return 0;
      return (o.price ?? 0) >= Number(most) === (o.go === 'no') ? 1 : -1;
    }
    if (isAnOffer) return wanted === undefined ? 0 : o.price === byPrice[wanted] ? 1 : -1;
    if (o.name !== undefined) return first === undefined ? 0 : o.name === first ? 1 : -1;
    return 0;
  };
  const said = options.map(speaks);
  const best = Math.max(...said);
  return { at: said.indexOf(best), knew: said.some((x) => x !== 0) };
}

export interface Tally {
  right: number;
  of: number;
  /** Chosen by a line that was given, and not as the owner would have. */
  misled: number;
}
/** With the lines and without them, by kind of decision. */
export function tally(s: WaysLab, tasks: readonly Decision[]): Map<Kind, { with: Tally; without: Tally }> {
  const all = new Map<Kind, { with: Tally; without: Tally }>();
  for (const d of tasks) {
    const none = (): Tally => ({ right: 0, of: 0, misled: 0 });
    const mine = all.get(d.kind) ?? { with: none(), without: none() };
    all.set(d.kind, mine);
    for (const [side, given] of [
      ['with', givenFor(s, d.task)],
      ['without', ''],
    ] as const) {
      const { at, knew } = choose(given, d.options);
      mine[side].of += 1;
      if (at === d.theirs) mine[side].right += 1;
      else if (knew) mine[side].misled += 1;
    }
  }
  return all;
}
