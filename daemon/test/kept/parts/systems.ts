import assert from 'node:assert/strict';
import type { JsonObject, SystemAnswer } from '@xinu/proto';
import { until } from '../../support/model-lab.ts';
import { BOOK, asArgs, byHand } from '../../systems/samples.ts';
import type { Part, World } from '../part.ts';
import { finds, says } from '../talk.ts';

const KEEPS = 'Keep a small book on paper for me.';
const AT = '/systems/primary/counter';
/** It buys once on paper, and the next start fills that order. How often it was started stands in its state alone. */
const TRADES = `const n = (input.state?.n ?? 0) + 1;
const price = 100 + n;
writeFileSync('out/pages/book.json', JSON.stringify({
  title: 'My book', blocks: [{ type: 'stat', id: 'n', label: 'Started', value: n }],
}));
gives({
  result: 'report',
  text: 'Started ' + n + ' times',
  marks: [{ instrument: 'AAA', price, at: input.now }],
  fills: input.book.open.map((o) => ({ order: o.id, price, at: input.now })),
  orders: n > 1 ? [] : [{ id: 'first', instrument: 'AAA', side: 'buy', quantity: '20', limit: 105, currency: 'USD' }],
  state: { n },
});`;

const seen = async ({ d }: World): Promise<SystemAnswer> =>
  (await d.phone.call('GET', AT)) as unknown as SystemAnswer;
const what = ({ system, runs }: SystemAnswer): JsonObject =>
  JSON.parse(
    JSON.stringify({ digest: system.digest, version: system.version, book: system.book ?? null, runs }),
  ) as JsonObject;

/** Starts its step and gives what is kept of it once that is over. */
async function starts(w: World): Promise<SystemAnswer> {
  const { d } = w;
  const runs = (): number => d.rows("SELECT 1 FROM system_runs WHERE slug = 'counter'").length;
  const before = runs();
  await d.phone.change('POST', `${AT}/steps/count/run`);
  await until('the step', () => runs() > before);
  const rests =
    "SELECT 1 FROM occurrences WHERE automation = 'sys-counter-count' AND state IN ('due', 'running')";
  await until('the end of the step', () => d.rows(rests).length === 0);
  return await seen(w);
}
const order = ({ d }: World): unknown[] =>
  d.rows('SELECT state, fill_micro AS fill FROM system_orders').map((o) => [o['state'], Number(o['fill'])]);

/** All of it is there, and its code goes on from what it had saved. */
async function goesOn(w: World, found: JsonObject): Promise<void> {
  assert.deepEqual(what(await seen(w)), found, 'the system is another one');
  assert.deepEqual(order(w), [['open', 0]], 'the order on paper is another one');
  const { runs } = await starts(w);
  assert.equal(runs[0]?.result, 'report', JSON.stringify(runs[0]));
  assert.deepEqual(order(w), [['filled', 102_000_000]], 'it does not know that it has bought');
}

/** Code that a bot has built, that the owner has kept, and that has run once, with its book on paper. */
export const systems: Part = {
  ...{ name: 'systems', letter: 'e' },
  talk: {
    [KEEPS]: [
      finds(
        'system',
        'try',
        asArgs(byHand(TRADES, { book: BOOK, pages: [{ name: 'book', title: 'My book', step: 'count' }] })),
      ),
      says('Tap Keep.'),
    ],
  },
  async put(w) {
    const { phone } = w.d;
    await w.ask(await w.thread(), KEEPS);
    const [keep] = w.d.rows(
      "SELECT id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = 'system_keep'",
    );
    assert.ok(keep, `nothing asks whether it is kept: ${w.shown().slice(-2500)}`);
    await phone.answer(String(keep['id']), { action: 'other' });
    await starts(w);
    await phone.change('POST', `${AT}/state`, { state: 'pause' });
    await phone.change('POST', `${AT}/state`, { state: 'resume' });
    return what(await seen(w));
  },
  tries: goesOn,
  // What starts by itself stands still until the owner lets it go on.
  async returns(w, found) {
    await w.d.phone.change('POST', `${AT}/state`, { state: 'resume' });
    await goesOn(w, found);
  },
};
