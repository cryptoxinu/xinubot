/** Kept without being told to: `node scope/run-keep.ts [held]`. Seeds as in `run-scope.ts`. Needs no model. */
import { interval, mean } from '../metrics.ts';
import { keep, saidOf, type Keeper, type Way } from './keep.ts';
import { buildSet } from './set.ts';

const seeds = process.argv[2] === 'held' ? [301, 302, 303] : [21, 22];
const said = seeds.flatMap((s) => saidOf(buildSet(s), s));
const WAYS: [string, Way, Keeper][] = [
  ['L12 as written, writer 0.9', 'as_written', { notes: 0.9, chatter: 0.1 }],
  ['Kept by itself, writer 0.9', 'kept_by_itself', { notes: 0.9, chatter: 0.1 }],
  ['Kept by itself, writer 0.8', 'kept_by_itself', { notes: 0.8, chatter: 0.1 }],
  ['Kept by itself, writer 0.7', 'kept_by_itself', { notes: 0.7, chatter: 0.2 }],
  ['Kept by itself, writer 0.9 that keeps no chatter apart', 'kept_by_itself', { notes: 0.9, chatter: 0.3 }],
];
const pct = (v: readonly number[]): string => {
  const [lo, hi] = interval(v);
  return `${(100 * mean(v)).toFixed(0)} (${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)})`;
};
console.log(`things said: ${said.length}, half of them chatter`);
console.log(
  '| Design | Kept without being told to | Kept when told to | Questions for each 100 things said | Chatter among 100 rows | Changes that stand beside the old value, of 100 |',
);
for (const [name, way, k] of WAYS) {
  const r = keep(said, way, k);
  console.log(
    `| ${name} | ${pct(r.byItself)} | ${pct(r.whenTold)} | ${r.asked.toFixed(1)} | ${r.rubbish.toFixed(0)} | ${r.doubled.toFixed(0)} |`,
  );
}
