// Gives the ordinary days of one owner (R-699) to the model of a bot: 120 orders and 20 with a risk, each of those in two
// talks. It runs in the workflow `live.yml` alone and costs money. A suite of its own, as one run may spend 5 dollars.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWN_ADDRESS } from '../../../daemon/src/models/profiles.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';
import { OUT, commitNow } from '../../src/runner.ts';
import {
  OWNER_ORDERS,
  RISK_ORDERS,
  type Result,
  figures,
  ownerGaps,
  scoreOwner,
  scoreRisk,
} from '../../told/owner.ts';
import { Ledger } from '../models/ledger.ts';
import { PROVIDERS } from '../models/providers.ts';
import { mainOf } from '../prefix/count.ts';
import { withCheap } from '../tasks/play.ts';
import { askingJudge } from './ask.ts';
import { playOwner } from './owner-play.ts';
import { liveAt } from './play.ts';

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

const model = await withCheap({ spec, key, ledger }, (_, lab) => Promise.resolve(mainOf(lab).model));
const days = await playOwner({ model: { at: liveAt(spec, model), key }, ledger });
const orders = await withCheap({ spec, key, ledger }, async (stream) => {
  const judge = askingJudge(stream);
  const scored: Result[] = [];
  for (const [i, o] of OWNER_ORDERS.entries()) {
    const heard = days.orders[i];
    if (heard !== undefined) scored.push(await scoreOwner(o, heard, judge));
  }
  return scored;
});
const risks = (['first', 'again'] as const).flatMap((talk) =>
  RISK_ORDERS.flatMap((o, i) => {
    const heard = days[talk][i];
    return heard === undefined ? [] : [scoreRisk(o, heard, talk)];
  }),
);

// Ids and numbers alone.
const found = { orders: figures(orders), risks: figures(risks) };
const about = { commit: commitNow(), startedAt, model, spentMicro: ledger.spentMicro };
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'told-owner.json'), `${JSON.stringify({ ...about, ...found }, null, 2)}\n`);
console.log(JSON.stringify(found, null, 2));
const open = ownerGaps(orders, risks);
console.log(open.length === 0 ? 'It does as told.' : open.join('\n'));
console.log(ledger.summary());
process.exitCode = open.length === 0 && !ledger.full ? 0 : 1;
