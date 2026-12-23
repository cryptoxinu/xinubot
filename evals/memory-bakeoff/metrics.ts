import { Rng } from './rng.ts';

export interface Score {
  category: string;
  /** Rank of the first item that answers, from 1; 0 when there is none in the list. */
  rank: number;
  /** An outdated or overruled item stands before it, or without it, among the first six. */
  stale: boolean;
  /** An outdated or overruled item is among the first six, and none that answers is. */
  staleOnly: boolean;
  leak: boolean;
}
export const KS = [1, 3, 6, 10] as const;

export function score(
  category: string,
  ranked: readonly string[],
  evidence: readonly string[],
  stale: readonly string[],
  foreign: readonly string[],
): Score {
  const good = ranked.findIndex((id) => evidence.includes(id));
  const bad = ranked.slice(0, 6).findIndex((id) => stale.includes(id));
  return {
    category,
    rank: good + 1,
    stale: bad >= 0 && (good < 0 || bad < good),
    staleOnly: bad >= 0 && (good < 0 || good > 5),
    leak: ranked.some((id) => foreign.includes(id)),
  };
}
export const hitAt =
  (k: number) =>
  (s: Score): number =>
    s.rank > 0 && s.rank <= k ? 1 : 0;
export const reciprocal = (s: Score): number => (s.rank > 0 && s.rank <= 10 ? 1 / s.rank : 0);
export const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

/** The 95 percent interval of a mean by resampling the questions. With `b`, that of the paired difference. */
export function interval(a: readonly number[], b?: readonly number[], rounds = 2000): [number, number] {
  const rng = new Rng(11);
  const d = b === undefined ? a : a.map((x, i) => x - (b[i] ?? 0));
  const means: number[] = [];
  for (let r = 0; r < rounds; r++) {
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[Math.floor(rng.next() * d.length)] ?? 0;
    means.push(s / Math.max(1, d.length));
  }
  means.sort((x, y) => x - y);
  return [means[Math.floor(rounds * 0.025)] ?? 0, means[Math.floor(rounds * 0.975)] ?? 0];
}
export function percentile(v: readonly number[], p: number): number {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
}
