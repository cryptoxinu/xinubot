/**
 * The figures of lane L12's gate, with the scripted writer: a table, and exit code 1 when a bar is not met.
 *
 *   node evals/memory/run.ts                                      the vectors of the tests; needs no file
 *   node evals/memory/run.ts --embedder <folder>                  Bekko, as the product runs it
 *   node evals/memory/run.ts --embedder <folder> --model granite  the other candidate
 *   --rows 0,50000   rows around the invented month   --only recall   some of the figures   --weeks 26   --seed 7
 *
 * The price of a day is one of the figures (`--only cost`): counted by the tokenizer of the model file when there is one.
 *
 * The folder holds `llama-server` with its libraries and the model files of tools/pinned-tools.json. How good a real
 * writer is shows evals/live/memory/keep.live.ts, which costs money.
 */
import { parseArgs } from 'node:util';
import { type Count, costFigures } from './cost.ts';
import { realEmbedder } from './embedder.ts';
import { type After, type Embed, type EvalLab, evalLab } from './lab.ts';
import {
  type Figure,
  keepFigures,
  passed,
  pauseFigures,
  recallFigures,
  saidFigures,
  scopeOf,
  storyFigures,
  table,
} from './measures.ts';

const { values } = parseArgs({
  options: {
    ...{ embedder: { type: 'string' }, model: { type: 'string', default: 'bekko' } },
    ...{ rows: { type: 'string', default: '0' }, only: { type: 'string', default: '' } },
    ...{ weeks: { type: 'string', default: '26' }, seed: { type: 'string', default: '7' } },
  },
});
const [seed, weeks] = [Number(values.seed), Number(values.weeks)];
const only = values.only.split(',').filter((o) => o !== '');

const suites: [string, (x: EvalLab) => Promise<Figure[]>][] = [
  ...values.rows
    .split(',')
    .map(Number)
    .map((rows): [string, (x: EvalLab) => Promise<Figure[]>] => [
      'recall',
      (x) => recallFigures(x, { rows, seed }),
    ]),
  ['said', saidFigures],
  ['keep', (x) => keepFigures(x, seed)],
  ['scope', (x) => scopeOf(x, seed)],
  ['pause', pauseFigures],
  ['story', (x) => storyFigures(x, { weeks, seed })],
];

const clean: (() => unknown)[] = [];
const t: After = { after: (fn) => void clean.push(fn as () => unknown) };
const all: Figure[] = [];
try {
  const real = values.embedder === undefined ? null : await realEmbedder(t, values.embedder, values.model);
  const embed: Embed | undefined = real?.embed;
  const counts: Count[] = real === null ? [] : [real.tokens];
  for (const [name, run] of suites)
    if (only.length === 0 || only.includes(name)) {
      const figures = await run(evalLab(t, embed === undefined ? {} : { embed }));
      console.log(table(figures));
      all.push(...figures);
    }
  if (only.length === 0 || only.includes('cost'))
    for (const count of [null, ...counts]) {
      const figures = await costFigures(t, count);
      console.log(table(figures));
      all.push(...figures);
    }
} finally {
  for (const fn of clean.reverse()) await fn();
}
// Without a model file the vectors are those of the tests, and what hangs on them says nothing.
const counted = all.filter((f) => values.embedder !== undefined || f.needs !== 'model file');
process.exitCode = counted.length > 0 && counted.every(passed) ? 0 : 1;
