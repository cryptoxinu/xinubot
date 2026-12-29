import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalCard } from '../../../proto/gen/ts/index.ts';
import { says } from '../../../daemon/test/support/loop-lab.ts';
import { logOf, reads, system, systemDay, tries } from '../../../daemon/test/systems/day.ts';
import { marketOf, picker } from '../../../daemon/test/systems/samples.ts';

const json = (body: string) => ({ type: 'application/json', body });
const dateOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

test('journey.S14: from a wish to thirty reports with one signature', async (t) => {
  let day = 0;
  const own = 'https://example.org/market.json';
  const y = await systemDay(
    t,
    [
      reads(own),
      tries(picker(own)),
      system('propose', { slug: 'stock-picker' }),
      says('It runs each morning from now on, on paper.'),
    ],
    {
      sites: (web, now) =>
        web.set('example.org/market.json', () => {
          const at = now() - 60_000;
          return json(marketOf(dateOf(at), at, { AAA: 100 + (day % 4), BBB: 150, SPY: 500 }));
        }),
    },
  );
  const { d } = y;
  const thread = await d.thread();
  assert.equal(
    await d.ask(thread, 'Research stocks for me and report each morning.'),
    'needs_owner',
    logOf(d) + y.back(),
  );
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  const sheet = JSON.parse(String(card?.['body'])) as ApprovalCard;
  assert.ok(JSON.stringify(sheet).includes(own), 'the sheet names the address');
  assert.equal(y.stored('stock-picker'), undefined);
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', logOf(d));
  const authority = JSON.parse(String(y.stored('stock-picker')?.['authority'])) as object;
  assert.deepEqual({ ...authority, keyId: '' }, { by: 'signed', keyId: '', inputs: [own] });
  const requests = d.script.seen.length;
  const before = y.cards().length;
  await y.noon();
  for (day = 1; day <= 30; day++) await y.morning(2);
  assert.equal(y.cards().length - before, 30, `each report has come: ${y.failed()}`);
  assert.deepEqual([y.asked(), d.script.seen.length], [1, requests]);
  const { system: view } = await y.one('stock-picker');
  assert.deepEqual([view.health, view.why], ['ok', 'signed']);
  d.script.check();
});
