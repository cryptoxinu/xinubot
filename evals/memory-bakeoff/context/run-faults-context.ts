/** The awkward cases of a context that does not fit: `node context/run-faults-context.ts`. */
import { carryOut, type Part } from './fit.ts';
import { FACTS, WRITER, type ModelFacts } from './models.ts';

const part = (id: string, kind: Part['kind'], tokens: number, live = false): Part => ({
  id,
  kind,
  tokens,
  live,
});
const history = (n: number, each: number): Part[] =>
  Array.from({ length: n }, (_, k) => part(`t${k}`, 'turn', each));
const prefix = part('prefix', 'prefix', 6_600);
const input = part('in', 'input', 200, true);
const by = (n: string): ModelFacts => FACTS.find((m) => m.name.startsWith(n)) as ModelFacts;
const small: ModelFacts = {
  ...by('GPT-6.2'),
  name: 'cloud model with 128K',
  window: 128_000,
  maxInput: 120_000,
};
const cases: [string, Part[], ModelFacts, number, number | undefined, number?][] = [
  [
    '88,000 tokens inside a run, then a 128K model takes over',
    [
      prefix,
      ...history(20, 3_400),
      part('r1', 'result', 9_000, true),
      part('r2', 'result', 4_000, true),
      input,
    ],
    small,
    1,
    undefined,
  ],
  [
    'the same, a local 30B model takes over',
    [
      prefix,
      ...history(20, 3_400),
      part('r1', 'result', 9_000, true),
      part('r2', 'result', 4_000, true),
      input,
    ],
    by('local, about'),
    1,
    undefined,
  ],
  [
    'the same, a local 8B model is offered',
    [prefix, ...history(20, 3_400), input],
    by('local, 4B'),
    1,
    undefined,
  ],
  [
    'the estimate is half of the truth, 128K model, nothing known yet',
    [prefix, ...history(20, 3_000), part('r', 'result', 12_000, true), input],
    small,
    2,
    undefined,
  ],
  [
    'the estimate is a third of the truth, 128K model',
    [prefix, ...history(20, 3_000), part('r', 'result', 12_000, true), input],
    small,
    3,
    undefined,
  ],
  [
    'a server takes 24,000 although its entry says 128K, inside a run',
    [
      prefix,
      ...history(4, 2_000),
      part('r1', 'result', 3_000, true),
      part('r2', 'result', 3_000, true),
      input,
    ],
    by('local, about'),
    1.1,
    1.1,
    24_000,
  ],
  [
    'one tool result of 1.5 million tokens',
    [prefix, ...history(5, 2_000), part('r', 'result', 1_500_000, true), input],
    by('Claude Sonnet'),
    1,
    1.1,
  ],
  [
    'thirty results of 15,000 in one run',
    [prefix, ...Array.from({ length: 30 }, (_, k) => part(`r${k}`, 'result', 15_000, true)), input],
    by('Claude Sonnet'),
    1,
    1.1,
  ],
  [
    'forty pictures of 1,600',
    [prefix, ...Array.from({ length: 40 }, (_, k) => part(`p${k}`, 'picture', 1_600)), input],
    by('Claude Sonnet'),
    1,
    1.1,
  ],
  [
    'the owner pastes 300,000 tokens to a 128K model',
    [prefix, part('in', 'input', 300_000, true)],
    small,
    1,
    1.1,
  ],
];
console.log('| Case | Model | What code does | Requests | Size sent, estimated | Result |');
for (const [name, parts, m, real, ratio, takes] of cases) {
  const r = carryOut(parts, m, WRITER, real, ratio === undefined ? {} : { ratio }, takes);
  console.log(
    `| ${name} | ${m.name} | ${r.steps.join(', ')} | ${r.requests} | ${r.size} | ${r.sent ? 'sent' : 'handed to another model'} |`,
  );
}
