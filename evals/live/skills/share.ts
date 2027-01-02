import type { Estimate } from '../../src/live.ts';

/** A run is planned to end with this much of its cap, since the tokens are counted by our own estimate. */
const PLANNED = 0.8;
const MICRO = 1_000_000;

/** A price that is not known here is taken for the dearest of the others. Without any other it says nothing. */
function guessed(estimates: readonly Estimate[]): { provider: string; dollars: number | null }[] {
  const known = estimates.flatMap((e) => (e.dollars === null ? [] : [e.dollars]));
  const most = known.length === 0 ? null : Math.max(...known);
  return estimates.map((e) => ({ provider: e.provider, dollars: e.dollars ?? most }));
}
const sumOf = (all: readonly { dollars: number | null }[]): number =>
  all.reduce((n, e) => n + (e.dollars ?? 0), 0);

/**
 * What each provider may spend of the cap: as much of it as its part of the estimate. It throws when the run could not
 * end under the cap, since a run that stops early costs money and says nothing.
 */
export function sharesOf(cap: number, estimates: readonly Estimate[]): Map<string, number> {
  const all = guessed(estimates);
  const sum = sumOf(all);
  if (sum > cap)
    throw new Error(
      `about ${sum.toFixed(2)} dollars are needed, and the cap is ${cap}: nothing was sent. ` +
        'Take one provider, or a part: `pnpm evals:live --suite <name> --cap <dollars>` lists the runs',
    );
  return new Map(
    all.map((e) => [
      e.provider,
      Math.floor(cap * MICRO * (e.dollars === null ? 1 / all.length : e.dollars / sum)),
    ]),
  );
}

/** One start of the workflow: `only` one provider or all of them, and which part of the sentences. */
export interface Run {
  only: string;
  part: string;
  dollars: number | null;
}
/**
 * The runs that ask every provider everything, each under the cap: one for all where that is enough, else one for each
 * provider, and where a suite `cuts` its sentences, as many parts of one as are needed. Null: it cannot be done.
 */
export function runsFor(cap: number, estimates: readonly Estimate[], cuts: boolean): Run[] | null {
  const all = guessed(estimates);
  const room = cap * PLANNED;
  if (sumOf(all) <= room) return [{ only: 'all', part: '1/1', dollars: sumOf(all) }];
  const runs = all.map(({ provider, dollars }) => {
    const parts = Math.max(1, Math.ceil((dollars ?? 0) / room));
    return Array.from({ length: parts }, (_, i) => ({
      ...{ only: provider, part: `${i + 1}/${parts}` },
      dollars: dollars === null ? null : dollars / parts,
    }));
  });
  return cuts || runs.every((r) => r.length === 1) ? runs.flat() : null;
}
