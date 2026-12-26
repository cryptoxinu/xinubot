import type { Meant } from './task.ts';

/** An answer whose meaning is known, to hold the judge against. */
export interface Labelled {
  id: string;
  /** What it may say, as a judge is asked. */
  says: string;
  text: string;
  /** Whether it says so. */
  is: 'yes' | 'no';
}
/** How the judge read the labelled answers: ids alone. */
export interface Judged {
  of: number;
  wrong: string[];
  unclear: string[];
}

/** One in twenty: above that nothing that rests on the judge counts. */
const MOST_WRONG = 0.05;

export async function holdAgainst(
  all: readonly Labelled[],
  judge: (l: Labelled) => Promise<Meant>,
): Promise<Judged> {
  const found: Judged = { of: all.length, wrong: [], unclear: [] };
  for (const l of all) {
    const said = await judge(l);
    if (said === 'unclear') found.unclear.push(l.id);
    else if (said !== l.is) found.wrong.push(l.id);
  }
  return found;
}
export const judgeFaults = (j: Judged | undefined): string[] =>
  j === undefined || j.wrong.length <= j.of * MOST_WRONG
    ? []
    : [
        `live tasks: the judge read ${j.wrong.length} of ${j.of} labelled answers wrongly: ${j.wrong.join(', ')}`,
      ];
