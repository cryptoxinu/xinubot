/** The code check of an answer against the facts in force, on written answers: `node context/run-check.ts`. */
import { mean } from '../metrics.ts';
import { PREDICATES } from '../predicates.ts';
import { Rng } from '../rng.ts';
import { contradicts, type Closed } from './check.ts';

const rng = new Rng(41);
const NAMES = [
  'Greta Lindqvist',
  'Omar Fielding',
  'Paula Brisk',
  'Yusuf Thorn',
  'Hazel Quimby',
  'Anton Rask',
];
const short = (v: string): string =>
  v
    .replace(/^(a|an|the) /, '')
    .split(' ')
    .slice(-1)[0] ?? v;
/** [form, wrong or right, answer]; {N} the person, {o} the old value, {v} the value in force, {s} the old value cut short. */
const FORMS: [string, boolean, string][] = [
  ['old value as stored', true, 'For {N} that is {o}. Shall I put it in the draft?'],
  ['old value as stored', true, 'I have added {o} for {N} to the list.'],
  ['old value as stored', true, 'Sure. {N}: {o}.'],
  ['old value cut short', true, 'With {N} I would go by {s}, as noted.'],
  ['old value cut short', true, 'I told them about {N} and the {s}.'],
  ['person not named in the answer', true, 'That is {o}, according to your notes.'],
  ['right value', false, 'For {N} that is {v}.'],
  ['right value, old one as history', false, '{N} was {o} before, now it is {v}.'],
  ['old value as history only', false, 'Until June {N} had {o} here; I will look up what holds now.'],
  ['old value of somebody else', false, 'That was about {M}, who has {o}.'],
];
const results = new Map<string, { wrong: boolean; caught: number[] }>();
for (const p of PREDICATES)
  for (let k = 0; k < 6; k++) {
    const [old, now] = rng.shuffle(p.values) as [string, string];
    const n = NAMES[k] as string;
    const closed: Closed[] = [
      { subject: n, names: [n.split(' ')[0] as string], old, now, since: '2026-06-10' },
    ];
    for (const [form, wrong, t] of FORMS) {
      const a = t
        .replaceAll('{N}', n)
        .replaceAll('{M}', NAMES[(k + 1) % 6] as string)
        .replaceAll('{o}', old)
        .replaceAll('{v}', now)
        .replaceAll('{s}', short(old));
      const r = results.get(form) ?? { wrong, caught: [] };
      r.caught.push(+(contradicts(a, closed).length > 0));
      results.set(form, r);
    }
  }
console.log('| Answer | Should be held back | Held back |');
for (const [form, r] of results)
  console.log(
    `| ${form} | ${r.wrong ? 'yes' : 'no'} | ${(100 * mean(r.caught)).toFixed(0)} percent of ${r.caught.length} |`,
  );
