import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { buys, mug, payLab } from '../support/checkout-lab.ts';
import { OpenApp } from '../support/open-app.ts';
import { readsOutside, says, SHOP } from '../support/vault-use-lab.ts';
import { BACKGROUND } from '../support/whole-daemon.ts';

const ORDER = 'Buy a blue mug at shop.example.com for up to €60';
const PATH = '/cart/checkout?step=pay';
async function ordered(t: TestContext, words: string, item = 'Blue mug', repeat = false) {
  const turns = [
    readsOutside('The shop sells mugs.'),
    buys(),
    ...(repeat ? [buys()] : []),
    says('I checked the order.'),
  ];
  const x = await payLab(
    t,
    (seen) => {
      if (seen.model !== BACKGROUND) return turns.shift();
      const text = seen.blocks.map((b) => b.text ?? '').join('\n');
      const message = /id: (\S+) \(new\)/.exec(text)?.[1];
      if (!message || !text.includes('<act>')) return says('{}');
      return says(
        JSON.stringify({
          ordered: 'yes',
          time: 'now',
          is_set: false,
          message,
          receivers: [],
          sum: '€60',
          is_most: true,
        }),
      );
    },
    { background: true },
  );
  const { d, shop } = x;
  const app = new OpenApp(d.phone, () => d.host.clock.now());
  await app.open();
  await x.always(await x.keepCard(), { perPurchase: 6000 });
  shop.now.page = { ...mug(item), path: PATH };
  shop.pressed = () => {
    shop.now.page = { ...mug(item, 12), path: PATH };
    return Promise.resolve();
  };
  const { runId } = await app.say(await d.thread(), words);
  assert.ok(typeof runId === 'string');
  const run = runId;
  const end = await d.settled(run);
  return { x, d, run, shop, end };
}

test('ordered.finished: a covered order after outside text pays once on the actual checkout page', async (t) => {
  const { x, d, shop, end } = await ordered(t, ORDER);
  assert.equal(end, 'succeeded', d.lines.slice(-4).join(''));
  assert.deepEqual(
    [shop.presses, x.waiting(), x.d.mac.vault.releases.asked.map((r) => r.under)],
    [1, 0, ['always']],
  );
  const [paid] = d.rows(
    "SELECT state, authorised_by, facts ->> '$.address.url' AS url FROM actions WHERE tool='buy'",
  );
  assert.deepEqual({ ...paid }, { state: 'confirmed', authorised_by: 'policy', url: SHOP + PATH });
  assert.equal(d.rows("SELECT id FROM cards WHERE kind='approval'").length, 0);
  const history = (await d.phone.call('GET', '/errands')) as unknown as { errands: { address: string }[] };
  assert.equal(history.errands[0]?.address, SHOP + PATH);
});

test('ordered.question: an order with only a price gets one question after outside text', async (t) => {
  const { x, d, run, shop, end } = await ordered(t, 'Buy this, up to €60');
  assert.equal(end, 'needs_owner');
  assert.equal(x.waiting(), 1);
  await x.allow();
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded');
  assert.equal(shop.presses, 1);
  assert.equal(d.rows("SELECT id FROM cards WHERE kind='approval'").length, 1);
});

test('ordered.quantity: ordering one does not buy a pair', async (t) => {
  const { shop, end } = await ordered(t, ORDER, '2 × Blue mug');
  assert.deepEqual([end, shop.presses], ['needs_owner', 0]);
});

test('ordered.spent: a changed price cannot use the same order again', async (t) => {
  const { shop, end } = await ordered(t, ORDER, 'Blue mug', true);
  assert.deepEqual([end, shop.presses], ['needs_owner', 1]);
});
