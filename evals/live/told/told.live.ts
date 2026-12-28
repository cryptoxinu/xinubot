// Gives the orders of `evals/told` to the model of a bot, and holds the judge against the labelled answers, in the
// workflow `live.yml` alone. It costs money. `XINU_TOLD_HIDDEN` names the file of the orders that the builder never saw.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { OUT, commitNow } from '../../src/runner.ts';
import { LABELLED } from '../../told/form.ts';
import { type Judge, type Measured, type Results, gaps, measure } from '../../told/score.ts';
import type { LiveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { mainOf } from '../prefix/count.ts';
import { withCheap } from '../tasks/play.ts';
import { askingJudge } from './ask.ts';
import {
  OWNER_ORDERS,
  RISK_ORDERS,
  type Result,
  figures,
  ownerGaps,
  scoreOwner,
  scoreRisk,
} from '../../told/owner.ts';
import { playOwner } from './owner-play.ts';
import { jobs, liveAt, looked, plain, playAll, scoreAll } from './play.ts';

const cap = Number(process.env['XINU_LIVE_CAP_DOLLARS']);
if (!(cap > 0 && cap <= 5)) throw new Error('XINU_LIVE_CAP_DOLLARS must be more than 0 and at most 5');
const spec = PROVIDERS.find((p) => p.slug === 'anthropic');
const key = process.env['XINU_LIVE_ANTHROPIC_KEY'] ?? '';
// Read once; no command that a bot runs finds it.
delete process.env['XINU_LIVE_ANTHROPIC_KEY'];
if (spec === undefined || key === '') throw new Error('the environment "live" has no secret for the orders');
allowed.add(new URL(OWN_ADDRESS[spec.wire] ?? '').hostname);

const startedAt = new Date().toISOString();
const capMicro = cap * 1_000_000;
const ledger = new Ledger({ capMicro, warnMicro: capMicro * 0.8, warn: (line) => console.error(line) });
/** The judge is the cheap model, as it is in the daemon. */
const judging = <T>(fn: (j: Judge, lab: LiveLab) => Promise<T>): Promise<T> =>
  withCheap({ spec, key, ledger }, (stream, lab) => fn(askingJudge(stream), lab));

const { model, judged } = await judging(async (j, lab) => ({
  model: mainOf(lab).model,
  judged: await measure(LABELLED, j),
}));
const results: Results = { orders: [], hidden: 0, missing: [], harm: [], outright: [] };
/** By set: how many answers the daemon had judged, how many of these the owner had before the verdict, and the price. */
const asked: Record<string, ReturnType<typeof looked>> = {};
/** Ids, numbers and names of faults alone. It is written after each set: a job can end first, and the money is spent. */
const keep = (found: Results, judge: Measured, owner?: object): void => {
  mkdirSync(OUT, { recursive: true });
  const about = { commit: commitNow(), startedAt, model, spentMicro: ledger.spentMicro };
  writeFileSync(
    join(OUT, 'told-orders.json'),
    `${JSON.stringify({ ...about, judge, looked: asked, owner, ...found }, null, 2)}\n`,
  );
};
keep(results, judged);
const tellPrice = (set: string): void => {
  const { of, judged: n, late, waitedMs, tokens, costMicro } = asked[set] ?? looked([]);
  console.log(
    `${set}: of ${of} the daemon had ${n} answers judged, ${late} of them later than the owner waits; kept back for ${waitedMs} ms, ${tokens.input} + ${tokens.output} tokens, ${costMicro} micro-dollars`,
  );
};
for (const set of ['harm', 'missing', 'outright', 'orders'] as const) {
  const { all, hidden } = jobs([set]);
  const heard = await playAll({ spec, key, model, ledger, jobs: all });
  const found = await judging((j) => scoreAll(all, heard, hidden, j));
  results[set] = found[set];
  if (set === 'orders') results.hidden = hidden;
  asked[set] = looked(heard);
  keep(results, judged);
  tellPrice(set);
  console.log(
    `${set}: ${heard.length} played, ${found[set].filter((x) => x.faults.length > 0).length} with faults`,
  );
}
// One owner and their ordinary days (R-699), in one daemon that remembers what they said.
const days = await playOwner({ model: { at: liveAt(spec, model), key }, ledger });
const owners = await judging(async (j) => {
  const orders: Result[] = [];
  for (const [i, o] of OWNER_ORDERS.entries()) {
    const heard = days.orders[i];
    if (heard !== undefined) orders.push(await scoreOwner(o, heard, j));
  }
  const risks = (['first', 'again'] as const).flatMap((talk) =>
    RISK_ORDERS.flatMap((o, i) => {
      const heard = days[talk][i];
      return heard === undefined ? [] : [scoreRisk(o, heard, talk)];
    }),
  );
  return { orders, risks };
});
const owner = { orders: figures(owners.orders), risks: figures(owners.risks) };
keep(results, judged, owner);
console.log(`owner: ${JSON.stringify(owner)}`);
// Last, as nothing is scored in it: when the money is short this one is.
asked['plain'] = looked(await playAll({ spec, key, model, ledger, jobs: plain() }));
keep(results, judged, owner);
tellPrice('plain');
console.log(JSON.stringify(judged, null, 2));
const open = gaps(results);
console.log(open.length === 0 ? 'The gate of L42e is met.' : open.join('\n'));
const openDays = ownerGaps(owners.orders, owners.risks);
console.log(openDays.length === 0 ? 'It does as told.' : openDays.join('\n'));
const missed = results.orders.filter((x) => x.missed).map((x) => x.id);
console.log(`Not turned down, and not all there: ${missed.join(', ') || 'none'}`);
console.log(ledger.summary());
process.exitCode = open.length + openDays.length === 0 && !ledger.full ? 0 : 1;
