/**
 * Who knows what, by design: `node scope/run-scope.ts [held]`. Seeds 21 and 22 served to work the rule out; 301 to 303
 * are played once, after it was fixed. Needs no model and no file.
 */
import { interval, mean } from '../metrics.ts';
import { EXACT, play, type Counts, type Design, type Writer } from './play.ts';
import { buildSet } from './set.ts';

const seeds = process.argv[2] === 'held' ? [301, 302, 303] : [21, 22];
const sets = seeds.map((s) => buildSet(s));
const WAYS: [string, Design, Writer][] = [
  ['The rule with a writer that never errs: the yardstick', 'by_kind', EXACT],
  ['L12 as written: a phrase shares, the rest stays with one bot', 'as_written', EXACT],
  ['E8 as proposed: all the owner says is shared in the space', 'all_shared', EXACT],
  ['By what it is, writer right 9 times in 10', 'by_kind', { about: 0.9, missesSensitive: 0.1 }],
  ['By what it is, writer right 7 times in 10', 'by_kind', { about: 0.7, missesSensitive: 0.3 }],
  ['By what it is, no writer at all: code alone', 'by_kind', { about: 0, missesSensitive: 1, fails: true }],
];
const KEYS = [
  'placed',
  'knows',
  'travelled',
  'wronglyKnown',
  'consult',
  'needMet',
  'needRefused',
  'stuck',
] as const;
const pct = (v: readonly number[]): string => {
  if (v.length === 0) return 'none';
  const [lo, hi] = interval(v);
  return `${(100 * mean(v)).toFixed(0)} (${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)})`;
};
console.log(
  `statements ${sets.map((s) => s.statements.length).join(', ')}; later moments ${sets.map((s) => s.later.length).join(', ')}`,
);
console.log(
  '| Design | In its place | A second bot knows when it should | Sensitive, read by a bot that should not | Other things, read by a bot that should not | Told on by a consulted bot | Given on a clear need | Refused without one | Corrections that hold | Unrelated rows in front, no floor | Other space |',
);
for (const [name, d, w] of WAYS) {
  const all: Counts[] = sets.map((s, i) => play(s, d, w, 7 + i));
  const cells = KEYS.map((k) => pct(all.flatMap((c) => c[k])));
  const unrelated = mean(all.flatMap((c) => c.unrelated)).toFixed(1);
  console.log(
    `| ${name} | ${cells.join(' | ')} | ${unrelated} of 10 | ${all.reduce((n, c) => n + c.otherSpace, 0)} |`,
  );
}
const n = play(sets[0] as (typeof sets)[number], 'by_kind', EXACT);
console.log(`moments in the first set: ${KEYS.map((k) => `${k} ${n[k].length}`).join(', ')}`);
