// `pnpm evals:live --suite <name> [--cap <dollars>]`: what a live suite would send, what that costs about, and the
// command that starts it. It sends nothing: the keys are in a protected environment, and the owner starts each run.
import { parseArgs } from 'node:util';
import { SHIPPED } from '../../daemon/src/models/vendor-list.ts';
import { PREFIX_CAP } from '../../daemon/src/prompt/assemble.ts';
import trace from '../../daemon/test/scripts/ten-turns.json' with { type: 'json' };
import { isMain } from '../../tools/src/lib.ts';
import { PROVIDERS } from '../live/models/providers.ts';
import { tokensOf } from '../live/skills/find.ts';
import { jobs } from '../live/told/play.ts';
import { LABELLED } from '../told/form.ts';
import { DUE } from '../told/score.ts';
import { drawFrom } from './tasks/draw.ts';
import { TASKS } from './tasks/manifest.ts';

const LARGEST_CAP = 5;
/** What a short answer holds, with the thinking before it at a low effort. */
const SHORT_ANSWER = 300;
/** What a turn adds to what is sent: the words of the owner, a page, the names in a folder. */
const TURN = 1_000;

/** Tokens that one provider is sent and sends. */
export interface Load {
  requests: number;
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  /** Of a suite that asks one provider alone, its name. */
  only?: string;
  /** What goes to its cheapest model beside that. */
  cheap?: Omit<Load, 'only' | 'cheap'>;
}
/** What an answer and its question take of the judge. */
const JUDGED = 800;
const judging = (requests: number): Omit<Load, 'only' | 'cheap'> => ({
  ...{ requests, input: requests * JUDGED, cachedRead: 0, cacheWrite: 0 },
  output: requests * SHORT_ANSWER,
});
/** The ten warm turns: each request reads what the one before it left in the cache, and adds to it. */
export function traceLoad(): Load {
  const load: Load = { requests: 0, input: 0, cachedRead: 0, cacheWrite: 0, output: 0 };
  let kept = 0;
  let next = trace.prefix;
  for (let turn = 0; turn < trace.turns; turn++)
    for (const { adds, writes } of trace.requests) {
      load.requests += 1;
      load.input += trace.volatile;
      load.cachedRead += kept;
      load.cacheWrite += next + adds;
      load.output += writes;
      kept += next + adds;
      next = writes;
    }
  return load;
}
/**
 * Each task with as many turns as the trace that finishes it. The first of a run fills the cache, and the others read it.
 * The daemon may have each last answer looked at (R-547).
 */
export function tasksLoad(): Load {
  const turns = Object.values(TASKS).map((make) => make(drawFrom(1), '/').traces.golden.length);
  const requests = turns.reduce((a, n) => a + n, 0);
  return {
    ...{ requests, input: requests * TURN, cachedRead: (requests - turns.length) * PREFIX_CAP },
    ...{ cacheWrite: turns.length * PREFIX_CAP, output: requests * SHORT_ANSWER, only: 'anthropic' },
    cheap: judging(turns.length),
  };
}
/** Hidden orders that the keeper adds at the start of a run. */
const HIDDEN_ORDERS = DUE.hidden;
/**
 * Each order once, with one more request where it has a page. The first request of a day fills the cache, and as the runs
 * come one after the other, the rest read the same prefix from it. Every answer is reckoned to go to both judges, though
 * code decides most of them.
 */
export function toldLoad(): Load {
  const { all, hidden } = jobs();
  const runs = all.length + HIDDEN_ORDERS - hidden;
  const paged = all.filter((j) => j.asked.pages !== undefined).length;
  const requests = runs + Math.ceil((paged * runs) / all.length);
  const judged = 2 * (runs + LABELLED.length);
  return {
    ...{ requests, input: requests * TURN, cachedRead: (requests - 1) * PREFIX_CAP, cacheWrite: PREFIX_CAP },
    ...{ output: requests * SHORT_ANSWER, only: 'anthropic' },
    cheap: judging(judged),
  };
}
export const LIVE: Readonly<Record<string, () => Promise<Load> | Load | null>> = {
  prefix: () => ({ requests: 1, input: PREFIX_CAP, cachedRead: 0, cacheWrite: 0, output: SHORT_ANSWER }),
  'cache-share': traceLoad,
  skills: async () => {
    const input = await tokensOf();
    return { requests: 64, input, cachedRead: 0, cacheWrite: 0, output: 64 * SHORT_ANSWER };
  },
  // What it sends depends on what each model can do, or on what it says.
  tasks: tasksLoad,
  told: toldLoad,
  models: () => null,
  memory: () => null,
};

export interface Estimate {
  provider: string;
  model: string;
  /** Null: no price is known here. Its catalogue may state one, and without any it is not run. */
  dollars: number | null;
}
/** What the load costs at each model of ours with a known price, the cheapest first. */
export const costs = (load: Load, models = SHIPPED.vendors.flatMap((v) => v.models)) =>
  models
    .flatMap(({ id, prices: [price] }) => {
      if (price === undefined) return [];
      const { input, cachedRead = input, cacheWrite = input, output } = price;
      const sum =
        load.input * input +
        load.cachedRead * cachedRead +
        load.cacheWrite * cacheWrite +
        load.output * output;
      return [{ model: id, output, dollars: sum / 1_000_000 }];
    })
    .sort((a, b) => a.output - b.output);
/** For the model that the product itself would suggest for a conversation: the middle one by price. */
export function estimate(load: Load): Estimate[] {
  return PROVIDERS.filter((p) => load.only === undefined || p.slug === load.only).map(
    ({ slug, wire, baseUrl }) => {
      const known = baseUrl === undefined ? SHIPPED.vendors.find((v) => v.wire === wire) : undefined;
      const all = costs(load, known?.models ?? []);
      const middle = all[Math.floor(all.length / 2)];
      if (middle === undefined) return { provider: slug, model: 'from its catalogue', dollars: null };
      const beside = load.cheap === undefined ? 0 : (costs(load.cheap, known?.models ?? [])[0]?.dollars ?? 0);
      return { provider: slug, model: middle.model, dollars: middle.dollars + beside };
    },
  );
}

/** Whole dollars from 1 to 5, as the workflow takes them. */
export function capOf(text: string): number {
  const cap = Number(text);
  if (!Number.isInteger(cap) || cap < 1 || cap > LARGEST_CAP)
    throw new Error(`a cap is a whole number of dollars from 1 to ${LARGEST_CAP}`);
  return cap;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { suite: { type: 'string' }, cap: { type: 'string' } } });
  const { suite = '', cap: text = '2' } = values;
  const cap = capOf(text);
  const sizes = Object.hasOwn(LIVE, suite) ? LIVE[suite] : undefined;
  if (sizes === undefined) throw new Error(`give --suite, one of ${Object.keys(LIVE).join(', ')}`);
  const load = await sizes();
  if (load === null) console.log(`${suite}: no estimate; it ends at the cap of ${cap} dollars at the latest`);
  else {
    const all = estimate(load);
    const both = [load, ...(load.cheap === undefined ? [] : [load.cheap])];
    const tokens = both.reduce((n, l) => n + l.input + l.cachedRead + l.cacheWrite, 0);
    const requests = both.reduce((n, l) => n + l.requests, 0);
    console.log(
      `${suite}: ${requests} requests and about ${tokens} tokens to ${load.only ?? 'each provider'}`,
    );
    for (const e of all)
      console.log(
        `  ${e.provider}, ${e.model}: ${e.dollars === null ? 'price not known here' : `about ${e.dollars.toFixed(2)} dollars`}`,
      );
    const sum = all.reduce((n, e) => n + (e.dollars ?? 0), 0);
    console.log(`  together about ${sum.toFixed(2)} dollars; it stops before ${cap}`);
    if (sum > cap) console.log('  That is more than the cap, so it would stop early, and that is no pass.');
  }
  console.log('Nothing was sent. The owner starts it with');
  console.log(`  gh workflow run live.yml --ref main -f suite=${suite} -f cap_dollars=${cap}`);
}

if (isMain(import.meta.url)) {
  try {
    await main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
