/**
 * Whether a real model finds the skills of a kept set. The set is given by its path and never committed.
 *
 *   node evals/live/skills/set.live.ts --set <file>              what it would send and cost; it sends nothing
 *   node evals/live/skills/set.live.ts --set <file> --ask        asks, with the keys and the cap of `live.yml`
 *   … --room 390                                                 with the room that the index had before entry 1036
 *
 * Before `--ask` comes `node evals/live/skills/fetch-embedder.ts`: this process reaches the providers and nothing else.
 * It prints numbers and none of the sentences, also when it fails.
 */
import { parseArgs } from 'node:util';
import { estimate } from '../../src/live.ts';
import { askProviders } from './providers.ts';
import { fetchEmbedder } from './fetch-embedder.ts';
import {
  askSet,
  hintsOf,
  loadOfSet,
  planOfSet,
  readSet,
  setNotAsked,
  setPassed,
  setTable,
  wordless,
} from './set.ts';

const { values } = parseArgs({
  options: { set: { type: 'string' }, room: { type: 'string' }, ask: { type: 'boolean', default: false } },
});
if (values.set === undefined) throw new Error('give --set <file>');
const room = values.room === undefined ? undefined : Number(values.room);
if (room !== undefined && !(room > 0)) throw new Error('--room is a number of tokens');
const set = readSet(values.set);
const plan = await wordless('the plan', planOfSet(set, room));
const { index, ...load } = await wordless('the load', loadOfSet(plan));
console.log(
  `${load.requests} requests; the index takes ${index} tokens; ${plan.left} wishes for a skill that is off are left out`,
);
if (values.ask) {
  const embedder = await fetchEmbedder();
  const hints = await wordless('the hints', hintsOf(plan, set, embedder));
  await askProviders({
    ...{ load, passed: setPassed, table: setTable, none: setNotAsked },
    ask: (lab, main) => askSet(lab, main, plan, hints, (line) => console.log(line)),
  });
} else {
  const { cachedRead, cacheWrite, ...rest } = load;
  const uncached = { ...rest, input: load.input + cachedRead + cacheWrite, cachedRead: 0, cacheWrite: 0 };
  const dollars = (n: number | null | undefined): string =>
    n == null ? 'an unknown number of' : n.toFixed(2);
  const whole = estimate(uncached);
  for (const [i, e] of estimate(load).entries())
    console.log(
      `${e.provider}, ${e.model}: ${dollars(e.dollars)} dollars, and ${dollars(whole[i]?.dollars)} without a cache`,
    );
  console.log('Nothing was sent.');
}
