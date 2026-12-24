// `pnpm evals:live --suite <name> [--cap <dollars>]`: what a live suite would send, what that costs about, and the
// command that starts it. It sends nothing: the keys are in a protected environment, and the owner starts each run.
import { parseArgs } from 'node:util';
import { SHIPPED } from '../../daemon/src/models/vendor-list.ts';
import { PREFIX_CAP } from '../../daemon/src/prompt/assemble.ts';
import trace from '../../daemon/test/scripts/ten-turns.json' with { type: 'json' };
import { isMain } from '../../tools/src/lib.ts';
import { PROVIDERS } from '../live/models/providers.ts';
import { tokensOf } from '../live/skills/find.ts';

const LARGEST_CAP = 5;
/** What a short answer holds, with the thinking before it at a low effort. */
const SHORT_ANSWER = 300;

/** Tokens that one provider is sent and sends. */
export interface Load {
  requests: number;
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
}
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
export const LIVE: Readonly<Record<string, () => Promise<Load> | Load | null>> = {
  prefix: () => ({ requests: 1, input: PREFIX_CAP, cachedRead: 0, cacheWrite: 0, output: SHORT_ANSWER }),
  'cache-share': traceLoad,
  skills: async () => {
    const input = await tokensOf();
    return { requests: 64, input, cachedRead: 0, cacheWrite: 0, output: 64 * SHORT_ANSWER };
  },
  // What it sends depends on what each model can do, or on what it says.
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
  return PROVIDERS.map(({ slug, wire, baseUrl }) => {
    const known = baseUrl === undefined ? SHIPPED.vendors.find((v) => v.wire === wire) : undefined;
    const all = costs(load, known?.models ?? []);
    const middle = all[Math.floor(all.length / 2)];
    if (middle === undefined) return { provider: slug, model: 'from its catalogue', dollars: null };
    return { provider: slug, model: middle.model, dollars: middle.dollars };
  });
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
    const tokens = load.input + load.cachedRead + load.cacheWrite;
    console.log(`${suite}: ${load.requests} requests and about ${tokens} tokens to each provider`);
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
