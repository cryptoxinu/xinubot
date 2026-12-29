// `pnpm evals:live --suite <name> [--cap <dollars>]`: what a live suite would send, what that costs about, and the
// command that starts it. It sends nothing: the keys are in a protected environment, and the owner starts each run.
import { parseArgs } from 'node:util';
import { SHIPPED } from '../../daemon/src/models/vendor-list.ts';
import { PREFIX_CAP } from '../../daemon/src/prompt/assemble.ts';
import trace from '../../daemon/test/scripts/ten-turns.json' with { type: 'json' };
import { isMain } from '../../tools/src/lib.ts';
import { PROVIDERS } from '../live/models/providers.ts';
import { SENTENCES, tokensOf } from '../live/skills/find.ts';
import { keptSetLoad } from '../live/skills/set.ts';
import { runsFor } from '../live/skills/share.ts';
import { LOOKUPS } from '../live/skills/lookups.ts';
import { REQUESTS, taskSkills } from '../live/tasks/pick.ts';
import { type Routed, ownSentences } from '../live/tasks/route.ts';
import { jobs, plain } from '../live/told/play.ts';
import { LABELLED } from '../told/form.ts';
import { OWNER_ORDERS, RISK_ORDERS } from '../told/owner.ts';
import { DUE } from '../told/score.ts';
import { loadOf } from '../live/vault/catch.ts';
import { type Part, partsOfRound, split } from './task-round.ts';
import { MANIFEST, TASKS } from './tasks/manifest.ts';
import { MEANINGS } from './tasks/meanings.ts';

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
const JUDGED = 900;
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
 * The daemon may have each last answer looked at (R-547), the judge of what an answer means may be asked in each task that
 * has such a check, and before that it reads the labelled answers.
 */
export function tasksLoad(full = false): Load {
  return costOfParts(full ? partsOfRound() : partsOfRound(Object.keys(TASKS)), true);
}
function costOfParts(parts: readonly Part[], calibrate: boolean): Load {
  const turns = parts.map((p) => p.turns);
  const starts = parts.reduce((n, p) => n + (p.turns ? (p.starts ?? 1) : 0), 0);
  const meant = parts.filter((p) => p.meaning).length;
  const requests = turns.reduce((a, n) => a + n, 0);
  return {
    ...{ requests, input: requests * TURN, cachedRead: (requests - starts) * PREFIX_CAP },
    ...{ cacheWrite: starts * PREFIX_CAP, output: requests * SHORT_ANSWER, only: 'anthropic' },
    cheap: judging(
      turns.length + parts.filter((p) => p.id === 'K40').length + meant + (calibrate ? MEANINGS.length : 0),
    ),
  };
}
export function pricedJobs(parts: readonly Part[], cap = 5) {
  const micro = (load: Load) => {
    const amount = estimate(load)[0]?.dollars;
    if (amount == null) throw Error('No price for the task model');
    return Math.ceil(amount * 1_000_000);
  };
  const prices = new Map(parts.map((p) => [p.id, micro(costOfParts([p], false))]));
  return split(
    parts.map((p) => p.id),
    prices,
    micro(costOfParts([], true)),
    cap * 1_000_000,
  );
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
  const scored = all.length + HIDDEN_ORDERS - hidden;
  const runs = scored + plain().length;
  const paged = all.filter((j) => j.asked.pages !== undefined).length;
  const requests = runs + Math.ceil((paged * scored) / all.length);
  return oneOwner(requests, 2 * (runs + LABELLED.length));
}
/** Requests that all read one prefix from the cache, and what a judge is asked beside them. */
const oneOwner = (requests: number, judged: number): Load => ({
  ...{ requests, input: requests * TURN, cachedRead: (requests - 1) * PREFIX_CAP, cacheWrite: PREFIX_CAP },
  ...{ output: requests * SHORT_ANSWER, only: 'anthropic', cheap: judging(judged) },
});
/** The days of one owner: what was said before counts too, and an order takes a request more for what it does. */
export function ownerLoad(): Load {
  const said = OWNER_ORDERS.length + OWNER_ORDERS.filter((o) => o.before !== undefined).length;
  return oneOwner(2 * said + 3 * 2 * RISK_ORDERS.length, 2 * (said + RISK_ORDERS.length));
}
/** One request for each sentence, with nothing kept from the one before. */
const oneEach = (requests: number, input: number): Load => ({
  ...{ requests, input, cachedRead: 0, cacheWrite: 0, output: requests * SHORT_ANSWER },
});
export const skillsLoad = async (): Promise<Load> => oneEach(SENTENCES.length, await tokensOf());
export const lookupsLoad = async (): Promise<Load> => oneEach(LOOKUPS.length, await tokensOf(LOOKUPS));
export const picksLoad = async (): Promise<Load> =>
  oneEach(REQUESTS.length, await tokensOf(REQUESTS, taskSkills()));
/** At most: code answers some of the sentences by itself. */
export const routesLoad = async (sentences: readonly Routed[] = ownSentences()): Promise<Load> =>
  oneEach(sentences.length, await tokensOf(sentences, []));

/** Those that take `only`, one provider, and those of them that take `part`, one part of the sentences. */
const ONE_PROVIDER: ReadonlySet<string> = new Set([
  'skills',
  'skills-set',
  'lookups',
  'task-picks',
  'task-routes',
  'vault',
]);
const IN_PARTS: ReadonlySet<string> = new Set(['task-routes']);
export const LIVE: Readonly<Record<string, () => Promise<Load> | Load | null>> = {
  prefix: () => ({ requests: 1, input: PREFIX_CAP, cachedRead: 0, cacheWrite: 0, output: SHORT_ANSWER }),
  'cache-share': traceLoad,
  skills: skillsLoad,
  'skills-set': keptSetLoad,
  lookups: lookupsLoad,
  'task-picks': picksLoad,
  'task-routes': () => routesLoad(),
  // What it sends depends on what each model can do, or on what it says.
  tasks: tasksLoad,
  told: toldLoad,
  'told-owner': ownerLoad,
  vault: () => loadOf(),
  models: () => null,
  memory: () => null,
  style: () => null,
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

/** The runs of a suite, what each costs about, and its command. */
export function planOf(suite: string, cap: number, all: readonly Estimate[]): string[] {
  const start = `gh workflow run live.yml --ref main -f suite=${suite} -f cap_dollars=${cap}`;
  if (!ONE_PROVIDER.has(suite)) return [`  ${start}`];
  const runs = runsFor(cap, all, IN_PARTS.has(suite));
  if (runs === null) return ['  No run of it can end under this cap.'];
  return runs.flatMap(({ only, part, dollars }) => {
    const cost = dollars === null ? 'price not known here' : `about ${dollars.toFixed(2)} dollars`;
    const which = `${only === 'all' ? '' : ` -f only=${only}`}${part === '1/1' ? '' : ` -f part=${part}`}`;
    return [
      `  ${only === 'all' ? 'all providers' : `${only}, part ${part}`}: ${cost}`,
      `    ${start}${which}`,
    ];
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { suite: { type: 'string' }, cap: { type: 'string' } } });
  const { suite = '', cap: text = '2' } = values;
  const cap = capOf(text);
  const sizes = Object.hasOwn(LIVE, suite) ? LIVE[suite] : undefined;
  if (sizes === undefined) throw new Error(`give --suite, one of ${Object.keys(LIVE).join(', ')}`);
  const load = await sizes();
  let plan = planOf(suite, cap, []);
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
    console.log(`  together about ${sum.toFixed(2)} dollars, and one run may spend ${cap}`);
    if (suite === 'tasks') {
      const full = tasksLoad(true);
      const missing = MANIFEST.filter(({ id }) => !TASKS[id]).map((r) => r.id);
      const [whole] = estimate(full);
      console.log(
        '  All ' +
          MANIFEST.length +
          ' tasks including the full tool budgets for ' +
          (missing.join(', ') || 'no missing cases') +
          '.',
      );
      console.log(
        '  ' +
          full.requests +
          ' main and ' +
          (full.cheap?.requests ?? 0) +
          ' judge requests, about ' +
          (whole?.dollars?.toFixed(2) ?? 'unknown') +
          ' dollars before the cap.',
      );
      const round = partsOfRound();
      for (const [name, parts] of [
        ['All cases', round],
        ['Paid key with the Claude plan', round.filter((p) => p.route === 'key')],
      ] as const) {
        const jobs = pricedJobs(parts, cap);
        const total = jobs.reduce((s, j) => s + j.estimateMicro, 0);
        const limits = jobs.reduce((s, j) => s + j.capMicro, 0);
        const usd = (micro: number) => '$' + (Math.ceil(micro / 10000) / 100).toFixed(2);
        console.log(name + ' about ' + usd(total) + ', including reserve ' + usd(limits));
        for (const job of jobs)
          console.log(
            '  Job about ' +
              usd(job.estimateMicro) +
              ', limit ' +
              usd(job.capMicro) +
              ' for ' +
              job.ids.join(', '),
          );
      }
      console.log(
        'Local checks without a model: ' +
          round
            .filter((p) => p.route === 'local')
            .map((p) => p.id)
            .join(', '),
      );
      console.log(
        'Owner plan: ' +
          round
            .filter((p) => p.route === 'plan')
            .map((p) => p.id)
            .join(', '),
      );
      for (const part of round) if (part.waiting) console.log(part.id + ' waiting for ' + part.waiting);
    }
    plan =
      suite === 'tasks'
        ? [
            '  ROUND=$(uuidgen)  # Keep this same name for both halves.',
            '  Owner plan on the Mac with paid extra use off: XINU_TASK_ROUND_ID="$ROUND" node evals/live/tasks/plan.live.ts',
            '  Remaining cases: gh workflow run live.yml --ref main -f suite=tasks -f task_round_id="$ROUND" -f task_round=paid -f cap_dollars=' +
              cap,
            '  Or all cases on the key: gh workflow run live.yml --ref main -f suite=tasks -f task_round_id="$ROUND" -f task_round=all -f cap_dollars=' +
              cap,
          ]
        : planOf(suite, cap, all);
  }
  console.log('Nothing was sent. The owner starts it with');
  for (const line of plan) console.log(line);
  if (suite !== 'tasks' && plan.filter((l) => l.includes('gh workflow run')).length > 1)
    console.log('One after the other: a run that waits is dropped when another one is started.');
  if (IN_PARTS.has(suite))
    console.log(
      'Then `gh run download <run> --dir <folder>/<run>` for each, and `node evals/live/tasks/route.sum.ts <folder>` adds them up.',
    );
}

if (isMain(import.meta.url)) {
  try {
    await main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 2;
  }
}
