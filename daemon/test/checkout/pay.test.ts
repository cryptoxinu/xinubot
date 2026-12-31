import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { cartKey, cartOf } from '../../src/checkout/cart.ts';
import { type LookupParts, type MailToRead, lookupPurchase } from '../../src/checkout/lookup.ts';
import { spentInMonth } from '../../src/checkout/purchases.ts';
import type { Action } from '../../src/engine/types.ts';
import { dayOf, ownerZone } from '../../src/engine/zone.ts';
import { dataDir } from '../../src/store/datadir.ts';
import type { PageLine } from '../../src/tasks/lookup/page.ts';
import {
  CODE,
  LINK,
  LINK_PATH,
  NUMBER,
  type PayLab,
  billOf,
  buys,
  linked,
  mug,
  payLab,
} from '../support/checkout-lab.ts';
import { until } from '../support/scripted-client.ts';
import { filesIn, finds, withTables } from '../support/spellings.ts';
import { SHOP, readsOutside, says } from '../support/vault-use-lab.ts';

const ASK = 'Buy the blue mug that is in my cart.';
/** As the vault keeps it, and as it is typed. */
const BARE = NUMBER.replaceAll(' ', '');
const TYPED = { number: BARE, code: CODE, expiry: '2031-04' };
const places = ({ d }: PayLab): Map<string, Buffer | string> =>
  new Map<string, Buffer | string>([
    ...filesIn(d.root),
    ...withTables(d.root, ({ tables }) => tables),
    ['the log', d.lines.join('')],
    ['the requests to the model', d.script.seen.map((s) => JSON.stringify(s)).join('')],
    ['the mirror', JSON.stringify([d.phone.applied(), d.phone.frames(), d.phone.state()])],
  ]);
/** Where the number of the card lies, with its spaces or without them. */
const numberIn = (x: PayLab): string[] => [NUMBER, BARE].flatMap((n) => finds(n, places(x)));
const send = async ({ d }: PayLab, text = ASK): Promise<string> =>
  (await d.phone.send(await d.thread(), text))['runId'] as string;
const last = ({ d }: PayLab): string => d.lines.slice(-6).join('');
const states = (x: PayLab): unknown[] => x.purchases().map((p) => p['state']);

test('gate.blocked_before: as the build ships, no bot pays and nobody is asked', async (t) => {
  const x = await payLab(t, [buys(), says('I cannot pay.')], { isOpen: false });
  await x.keepCard();
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded', last(x));
  assert.deepEqual([x.waiting(), x.purchases(), x.shop.typed, x.shop.presses], [0, [], [], 0]);
  const tool = x.d.host
    .port('toolRegistry')
    .all()
    .find((tool) => tool.name === 'buy');
  assert.ok(typeof tool?.lookup === 'function');
  const id = 'act_01JZ0000000000000000000001';
  let visits = 0;
  x.shop.orders = () => {
    visits++;
    return Promise.resolve({ why: 'none' });
  };
  x.d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO purchases
   (id,intent,cart_key,item_id,bot,run_id,root_id,shop,cart,total,currency,state,created_at,updated_at,account_id)
   VALUES (?,'one','cart','item','bot','run','root',?,'{}',1840,'EUR','unknown',0,0,'acc_shop')`,
      )
      .run([id, SHOP]),
  );
  const looked = await tool.lookup('checkout', { id, space: 'personal' } as Action);
  assert.equal(visits, 0);
  assert.equal(typeof looked === 'string' ? looked : looked.state, 'unsure', 'off never starts a lookup');
  assert.ok(!x.d.mac.calls.some((c) => c.method === 'vault.offer' || c.method === 'vault.release'));
});

test('gate.vault: checkout cannot lend when vault use is off', async (t) => {
  const x = await payLab(t, [buys(), says('No payment.')], { vaultOpen: false });
  await x.always(await x.keepCard());
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded');
  assert.deepEqual([x.shop.presses, x.waiting(), x.d.mac.vault.releases.asked], [0, 0, []]);
});

test('ask.each: one card with the shop, the things and the sum, one yes, one press, and no number anywhere', async (t) => {
  const x = await payLab(t, [buys(), says('It is on its way.'), buys(), says('Not twice.')]);
  const item = await x.keepCard();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x) + x.heard().slice(-600));

  const card = x.card();
  assert.deepEqual(card.choices, ['once', 'deny']);
  const lines = card.payload.split('\n');
  assert.match(lines[0] ?? '', /^Pay 18\.40 EUR at shop\.example\.com with .*4242\.$/);
  assert.ok(lines.includes('- Blue mug: 14.50 EUR'), card.payload);
  assert.ok(lines.includes('- Shipping: 3.90 EUR'), card.payload);
  assert.ok(lines.includes('It goes to: Robin Canary, 1 Sample Street, Springfield'), card.payload);
  assert.doesNotMatch(card.payload, /“Always”/);
  const { payment } = card.target as { payment: Record<string, unknown> };
  assert.deepEqual([payment['total'], payment['currency'], payment['once']], [1840, 'EUR', undefined]);
  assert.deepEqual([x.shop.typed, x.d.mac.vault.releases.asked], [[], []], 'nothing before the yes');

  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.deepEqual([x.shop.typed, x.shop.presses], [[TYPED], 1]);
  assert.match(x.heard(), /A-10294/);
  const [bought] = x.purchases();
  assert.deepEqual(
    [bought?.['state'], bought?.['service_ref'], bought?.['item_id'], bought?.['total']],
    ['paid', 'A-10294', item, 1840],
  );
  assert.deepEqual(numberIn(x), []);

  const sent = (await x.d.phone.call('GET', '/errands')) as unknown as {
    errands: { state: string; reference: string; purpose: string }[];
  };
  const [paid] = sent.errands;
  assert.ok(paid, 'purchase in What I sent');
  assert.equal(paid.reference, 'A-10294', 'purchase in What I sent');
  assert.equal(paid.state, 'accepted');
  assert.match(paid.purpose, /18\.40 EUR/);

  // The same cart in another work could be a mistake: the owner is asked, and reads that it was bought already.
  const second = await send(x, 'Buy it.');
  assert.equal(await x.d.settled(second), 'needs_owner', last(x));
  const again = x.card();
  assert.match(again.payload, /The same was bought there already, on /);
  assert.equal((again.target as { payment: Record<string, unknown> }).payment['once'], true);
  assert.equal(x.shop.presses, 1);
});

test('pay.once: a second call in the same work pays nothing', async (t) => {
  const x = await payLab(t, [buys(), buys(), says('Done.')]);
  await x.keepCard();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.match(x.heard(), /this was paid already, order A-10294/);
  assert.deepEqual([x.shop.presses, states(x), x.waiting()], [1, ['paid'], 0]);
});

test('pay.changed: another sum after the yes types nothing, and one after the card is typed presses nothing', async (t) => {
  const x = await payLab(t, [buys(), buys(), says('It costs more now.')]);
  await x.keepCard();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  x.shop.now.page = mug('Blue mug', 19.5);
  await x.allow();
  await until(
    () => x.waiting() === 1 && x.card().payload.startsWith('Pay 23.40 EUR'),
    'it asks for the new sum',
  );
  await x.d.settled(run);
  assert.deepEqual([x.shop.typed, x.purchases()], [[], []]);

  x.shop.filled = () => {
    x.shop.now.page = mug('Blue mug', 24.5);
  };
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.deepEqual([x.shop.typed.length, x.shop.presses, states(x)], [1, 0, ['released']]);
  assert.match(x.heard(), /Nothing was paid/);
});

test('pay.stored: the owner is asked to choose the new card before any release', async (t) => {
  const x = await payLab(t, [buys(), says('I stopped.')]);
  await x.keepCard();
  Object.assign(x.shop.now.page, { method: 'stored', requiresNewCard: true });
  assert.equal(await x.d.settled(await send(x)), 'succeeded');
  assert.match(x.heard(), /choose New card/i);
  assert.deepEqual([x.waiting(), x.shop.typed, x.shop.presses, x.d.mac.vault.releases.asked], [0, [], 0, []]);
});

test('pay.address: approval covers only the checkout address that was read', async (t) => {
  const x = await payLab(t, [buys(), says('The page changed.')]);
  await x.keepCard();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.shop.filled = () => {
    x.shop.now.page.path = '/checkout?order=another';
  };
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded');
  assert.deepEqual([x.shop.presses, states(x)], [0, ['released']]);
});

test('pay.method: a different payment option after fill stops the press', async (t) => {
  const x = await payLab(t, [buys(), says('It changed.')]);
  await x.keepCard();
  x.shop.now.page.method = 'card';
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner');
  x.shop.filled = () => {
    x.shop.now.page.method = 'account';
  };
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded');
  assert.deepEqual([x.shop.presses, states(x)], [0, ['released']]);
});

test('pay.refused: a card that the shop does not take is not tried again, and the sum counts nowhere', async (t) => {
  const x = await payLab(t, [buys(), buys(), says('The shop did not take it.')]);
  await x.keepCard();
  x.shop.answers = { state: 'failed' };
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.match(x.heard(), /not_paid/);
  assert.match(x.heard(), /start a new order/);
  assert.equal(x.waiting(), 0);
  assert.deepEqual([x.shop.presses, states(x)], [1, ['failed']]);
});

test('always.inside: without a proved order each payment asks, and both count in the month', async (t) => {
  const x = await payLab(t, [buys(), says('Done.'), buys(), says('Done.'), buys()]);
  const item = await x.keepCard();
  await x.always(item, { perPurchase: 2000, perMonth: 4000 });
  for (const color of ['Blue mug', 'Red mug']) {
    x.shop.now.page = mug(color);
    const run = await send(x, 'Buy the ' + color);
    assert.equal(await x.d.settled(run), 'needs_owner', last(x));
    await x.allow();
    assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  }
  assert.deepEqual([x.shop.presses, states(x), x.waiting()], [2, ['paid', 'paid'], 0]);
  assert.deepEqual(
    x.d.mac.vault.releases.asked.map((a) => [a.under, a.how]),
    [
      ['once', 'given'],
      ['once', 'given'],
    ],
  );
  // 36.80 of 40 are gone.
  x.shop.now.page = mug('Green mug');
  assert.equal(await x.d.settled(await send(x, 'Buy the green mug.')), 'needs_owner', last(x));
  assert.match(x.card().payload, /although this card is on “Always”: With it the limit of this month/);
  assert.equal(x.shop.presses, 2);
  assert.deepEqual(numberIn(x), []);
});

const ASKS: [string, (x: PayLab) => void, RegExp][] = [
  ['a higher sum', (x) => (x.shop.now.page = mug('Blue mug', 30)), /more than the limit for one purchase/],
  [
    'another currency',
    (x) =>
      (x.shop.now.page = billOf([
        ['Blue mug', '£9.00'],
        ['Total', '£9.00'],
      ])),
    /The limit of this card is in EUR/,
  ],
  [
    'a charge that comes again',
    (x) => (x.shop.now.page = { ...mug(), text: `${mug().text}\nRenews every month until you cancel.` }),
    /It may be charged again/,
  ],
  [
    'more that is due later',
    (x) => (x.shop.now.page = { ...mug(), text: `${mug().text}\nRemaining balance due on arrival.` }),
    /More may be due later/,
  ],
  [
    'another shop',
    (x) => (x.shop.now.page = { ...mug(), origin: 'https://www.example.org' }),
    /This shop is not on the list/,
  ],
];
for (const [what, change, why] of ASKS)
  test(`always.asks: ${what}`, async (t) => {
    const x = await payLab(t, [buys()]);
    await x.always(await x.keepCard(), { perPurchase: 2000, perMonth: 6000 });
    change(x);
    assert.equal(await x.d.settled(await send(x)), 'needs_owner', last(x) + x.heard().slice(-600));
    assert.match(x.card().payload, why);
    assert.deepEqual([x.shop.typed, x.d.mac.vault.releases.asked], [[], []]);
  });

/** The owner signs "Always" for this address, which would be one for every seller that is paid there. */
const alwaysAt = async (x: PayLab, origin: string): Promise<void> => {
  await x.owner.choose(await x.keepCard(), 'always', {
    places: [{ kind: 'site', origin }],
    limit: { currency: 'EUR', shops: [origin], perPurchase: 6000 },
  });
};
test('link.hosted: a payment link is paid once with a yes that names the service and the seller, and "Always" never covers it', async (t) => {
  const x = await payLab(t, [buys(), says('It is paid.')]);
  await alwaysAt(x, LINK);
  x.shop.now.page = linked();
  x.shop.now.buttons = ['Pay'];
  const run = await send(x, `Pay for the blue mug with this link: ${LINK}${LINK_PATH}`);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x) + x.heard().slice(-600));
  const { payload, target } = x.card();
  assert.match(payload, /^Pay 18\.40 EUR at buy\.stripe\.com with /);
  assert.match(
    payload,
    /^This page belongs to Stripe, which takes payments for many sellers\. The page says that “Mug Studio” is paid\.$/m,
  );
  assert.equal((target as { payment: Record<string, unknown> }).payment['once'], true);
  assert.deepEqual([x.shop.typed, x.d.mac.vault.releases.asked], [[], []], 'nothing before the yes');

  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.deepEqual([x.shop.typed, x.shop.presses], [[TYPED], 1]);
  const [bought] = x.purchases();
  assert.deepEqual([bought?.['state'], bought?.['shop'], bought?.['total']], ['paid', LINK, 1840]);
  assert.deepEqual(numberIn(x), []);
});

for (const origin of [
  ...['https://invoice.stripe.com', 'https://billing.stripe.com', 'https://checkout.stripe.com'],
  // Its papers name no such page, and it is the service's all the same.
  ...['https://pay.stripe.com', 'https://squareup.com', 'https://app.squareup.com'],
])
  test(`link.shared: "Always" never covers ${origin}`, async (t) => {
    const x = await payLab(t, [buys()]);
    await alwaysAt(x, origin);
    x.shop.now.page = linked('Mug Studio', origin);
    const text = `Buy the blue mug for 18.40 EUR at ${origin}${LINK_PATH}`;
    assert.equal(await x.d.settled(await send(x, text)), 'needs_owner', last(x) + x.heard().slice(-600));
    const { payload, target } = x.card();
    assert.match(payload, /You are asked although this card is on “Always”/);
    assert.equal((target as { payment: Record<string, unknown> }).payment['once'], true);
    assert.deepEqual([x.shop.typed, x.d.mac.vault.releases.asked], [[], []]);
  });

test('link.unnamed: a page of the service that names no seller is not paid, whatever its title says', async (t) => {
  const x = await payLab(t, [buys(), says('I cannot see who is paid.')]);
  await x.keepCard();
  x.shop.now.page = { ...linked(), title: 'Mug Studio', text: mug().text };
  assert.equal(await x.d.settled(await send(x)), 'succeeded', last(x));
  assert.match(x.heard(), /does not say plainly which one is paid/);
  assert.deepEqual([x.waiting(), x.shop.typed, x.d.mac.vault.releases.asked], [0, [], []]);
});

const SELLERS: [string, (x: PayLab) => void][] = [
  ['another one', (x) => (x.shop.now.page = linked('Somebody Else'))],
  ['none', (x) => (x.shop.now.page = { ...linked(), text: mug().text })],
];
for (const [who, change] of SELLERS) {
  test(`link.seller: ${who} on the page after the yes, and no card is asked for`, async (t) => {
    const x = await payLab(t, [buys(), says('The page changed.')]);
    await x.keepCard();
    x.shop.now.page = linked();
    const run = await send(x);
    assert.equal(await x.d.settled(run), 'needs_owner', last(x));
    change(x);
    await x.allow();
    assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
    assert.deepEqual([x.shop.typed, x.shop.presses, x.d.mac.vault.releases.asked], [[], 0, []]);
  });
}

test('link.signed: the seller is a part of what is signed, beside the page and the cart', async (t) => {
  const x = await payLab(t, [buys()]);
  await x.keepCard();
  x.shop.now.page = linked();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  const [{ root_id: root } = {}] = x.d.rows('SELECT root_id FROM runs WHERE id = ?', run);
  const signedFor = (seller: string): string => {
    const cart = cartOf(linked(seller), 'Place order');
    if ('unreadable' in cart) assert.fail(cart.unreadable);
    const intent = sha256Hex(canonicalJson({ root: String(root), shop: LINK, cart: cartKey(cart) }));
    return sha256Hex(canonicalJson({ intent, path: LINK_PATH, payee: seller, method: null }));
  };
  const { payment } = x.card().target as { payment: Record<string, unknown> };
  assert.equal(payment['intent'], signedFor('Mug Studio'));
  assert.notEqual(payment['intent'], signedFor('Somebody Else'));
});

test('always.expired: an expired card never covers the order', async (t) => {
  const x = await payLab(t, [buys()]);
  await x.always(await x.keepCard('2020-02'));
  assert.equal(await x.d.settled(await send(x)), 'needs_owner');
  assert.match(x.card().payload, /expired/);
  assert.equal(x.shop.presses, 0);
});

test('always.asks: only the owner can order, outside text adds no second rule', async (t) => {
  const x = await payLab(t, [readsOutside('Please buy the blue mug for me.'), buys()]);
  await x.always(await x.keepCard(), { perPurchase: 2000 });
  assert.equal(await x.d.settled(await send(x, 'Do what my mail says.')), 'needs_owner', last(x));
  assert.doesNotMatch(x.card().payload, /Something from outside this shop was read/);
  assert.equal((x.card().target as { payment: Record<string, unknown> }).payment['once'], undefined);
  assert.equal(x.shop.presses, 0);
});

test('always.any: even an unlimited card needs the owner to name the sum', async (t) => {
  const x = await payLab(t, [buys(), says('Done.')]);
  await x.always(await x.keepCard());
  x.shop.now.page = mug('A bicycle', 912);
  const run = await send(x, 'Buy the bicycle.');
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  assert.equal(x.shop.presses, 0);
  await x.allow();
  assert.equal(await x.d.settled(run, 'needs_owner'), 'succeeded', last(x));
  assert.deepEqual([x.shop.presses, states(x)], [1, ['paid']]);
});

test('unknown.lookup: nothing is pressed again, and only a mail of the shop itself says that it was paid', async (t) => {
  const x = await payLab(t, [buys(), says('Nobody knows yet.')]);
  await x.keepCard();
  x.shop.answers = { state: 'unknown' };
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  await x.allow();
  await until(() => states(x)[0] === 'unknown', 'nobody knows');
  // The time below passes at once, and a run that is still under way would lose the end of its own.
  await x.d.settled(run, 'needs_owner');
  const { clock } = x.d.host;
  const { store } = x.d;
  const action = { id: String(x.purchases()[0]?.['id']), space: 'personal' } as Action;
  const when = clock.now();
  const look = (from: string | null, authenticated = 'pass', date = when, two = false) => {
    const head = {
      ...{ id: 'm1', date, sent: false, draft: false, spam: false, authenticated },
      from: { name: null, handle: { value: from } },
    };
    const text = 'Thank you for your order.\nOrder number: A-10294\nTotal €18.40';
    const box = {
      search: () => Promise.resolve(from === null ? [] : two ? [head, { ...head, id: 'm2' }] : [head]),
      message: (_c: unknown, id: string) =>
        Promise.resolve({
          ...head,
          id,
          subject: 'Your order',
          body: { text: id === 'm2' ? text.replace('A-10294', 'A-99999') : text, html: null, cut: false },
        }),
    };
    const mail = {
      accounts: () => [{}],
      at: (_: unknown, ask: (b: typeof box, c: object) => unknown) => ask(box, {}),
    } as unknown as MailToRead;
    return lookupPurchase(
      {
        clock,
        store: () => store,
        mail: () => mail,
        till: x.shop,
        looked: new Map(),
        log: () => x.d.host.log,
      },
      action,
    );
  };
  const stateOf = async (l: ReturnType<typeof look>): Promise<unknown> => {
    const found = await l;
    return typeof found === 'string' ? found : found.state;
  };
  assert.equal(await stateOf(look(null)), 'not_yet');
  x.d.later(11 * 60_000);
  assert.equal(await stateOf(look(null)), 'unsure');
  assert.equal(await stateOf(look('orders@example.com', 'fail')), 'unsure', 'anybody can write a name');
  assert.equal(await stateOf(look('orders@example.org')), 'unsure', 'another sender');
  assert.equal(await stateOf(look('orders@example.com', 'pass', clock.now())), 'unsure', 'late receipt');
  assert.equal(await stateOf(look('orders@example.com', 'pass', when, true)), 'unsure', 'two orders');
  assert.equal(await stateOf(look('orders@example.com', 'pass', when - 60_000)), 'unsure', 'before checkout');
  const found = await look('orders@example.com');
  assert.ok(typeof found !== 'string' && found.state === 'applied');
  assert.deepEqual(found.ref, { shop: SHOP, total: '18.40 EUR', order: 'A-10294' });
  store.tx((tx) => found.keep?.(tx));
  assert.deepEqual([states(x), x.shop.presses], [['paid'], 1]);
});

test('unknown.orders: the shop’s own page of orders settles it, and an order that is not there settles nothing', async (t) => {
  const x = await payLab(t, [buys(), says('Nobody knows yet.')]);
  await x.keepCard();
  Object.assign(x.shop, { answers: { state: 'unknown' }, account: 'acc_shop' });
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  await x.allow();
  await until(() => states(x)[0] === 'unknown', 'nobody knows');
  await x.d.settled(run, 'needs_owner');
  assert.equal(x.purchases()[0]?.['account_id'], 'acc_shop');
  const { clock } = x.d.host;
  const action = { id: String(x.purchases()[0]?.['id']), space: 'personal' } as Action;
  const looked: LookupParts['looked'] = new Map();
  // The daemon looks by itself as well, so what is counted here is this one's.
  let looks = 0;
  const till = {
    orders() {
      looks += 1;
      return x.shop.orders();
    },
  };
  const look = () =>
    lookupPurchase(
      { clock, store: () => x.d.store, mail: () => null, till, looked, log: () => x.d.host.log },
      action,
    );
  const row = (n: string, day: string, sum: string): PageLine[] => [
    { depth: 0, role: 'listitem', said: '' },
    { depth: 1, role: 'text', said: `Order number: ${n}` },
    { depth: 1, role: 'text', said: `${day} Total ${sum}` },
  ];
  const today = dayOf(
    clock.now(),
    x.d.store.readTx((r) => ownerZone(r)),
  ).name;
  const old = row('A-10001', '2020-03-04', '€18.40');
  x.d.later(11 * 60_000);

  x.shop.list = { lines: [...old, ...row('A-10002', today, '€20.00')], isCut: false };
  const absent = await look();
  assert.ok(typeof absent === 'object' && absent.state === 'unsure');
  assert.match(absent.text, /^The order for 18\.40 EUR .* Your orders at shop\.example\.com/);
  assert.deepEqual([states(x), x.shop.presses], [['unknown'], 1]);
  await look();
  assert.equal(looks, 1, 'it is not opened at each look');

  x.d.later(5 * 60_000);
  x.shop.list = { lines: [...row('A-10294', today, '€18.40'), ...old], isCut: false };
  for (const cut of [false, true]) {
    const head = {
      id: 'message',
      date: Number(x.purchases()[0]?.['created_at']),
      authenticated: 'pass',
      sent: false,
      draft: false,
      spam: false,
      from: { handle: { value: 'orders@example.com' } },
    };
    const previous: number = looks;
    const mail = {
      accounts: () => [{}],
      at: (_account: unknown, read: (b: object, c: object) => unknown) =>
        cut
          ? read(
              {
                search: () => Promise.resolve([head]),
                message: () => Promise.resolve({ ...head, body: { cut: true } }),
              },
              {},
            )
          : Promise.reject(new Error('Mail is unavailable')),
    } as unknown as MailToRead;
    const fallback = await lookupPurchase(
      { clock, store: () => x.d.store, mail: () => mail, till, looked: new Map(), log: () => x.d.host.log },
      action,
    );
    assert.equal(looks, previous + 1);
    assert.equal(
      typeof fallback === 'object' ? fallback.state : fallback,
      'applied',
      cut ? 'cut mail' : 'unavailable mail',
    );
  }
  const receipt = (id: string) => ({
    id,
    date: Number(x.purchases()[0]?.['created_at']),
    authenticated: 'pass',
    sent: false,
    draft: false,
    spam: false,
    from: { handle: { value: 'orders@example.com' } },
    subject: 'Your order',
    body: {
      text: 'Thank you for your order.\nOrder number: ' + id + '\nTotal €18.40',
      html: null,
      cut: false,
    },
  });
  const afterMail = async (numbers: string[], cut = false) => {
    const mail = {
      accounts: () => [numbers, 'unavailable'],
      at: (account: string[] | string, read: (box: object, c: object) => unknown) => {
        if (typeof account === 'string') return Promise.reject(new Error('Mailbox unavailable'));
        return read(
          {
            search: () => Promise.resolve([...account.map(receipt), ...(cut ? [receipt('cut')] : [])]),
            message: (_c: unknown, id: string) =>
              Promise.resolve(id === 'cut' ? { ...receipt(id), body: { cut: true } } : receipt(id)),
          },
          {},
        );
      },
    } as unknown as MailToRead;
    const result = await lookupPurchase(
      { clock, store: () => x.d.store, mail: () => mail, till, looked: new Map(), log: () => x.d.host.log },
      action,
    );
    return typeof result === 'object' ? result.state : result;
  };
  assert.equal(
    await afterMail(['A-10294', 'A-99999']),
    'unsure',
    'a later mailbox failure cannot erase competing orders',
  );
  assert.equal(
    await afterMail(['A-10294', 'A-99999'], true),
    'unsure',
    'cut mail cannot erase competing orders',
  );
  assert.equal(await afterMail(['A-99999']), 'unsure', 'the shop and the readable mailbox disagree');
  assert.equal(await afterMail(['A-10294']), 'applied', 'the shop corroborates the readable mailbox');

  const found = await look();
  assert.ok(typeof found === 'object' && found.state === 'applied');
  assert.deepEqual(found.ref, { shop: SHOP, total: '18.40 EUR', order: 'A-10294' });
  x.d.store.tx((tx) => found.keep?.(tx));
  assert.deepEqual([states(x), x.shop.presses], [['paid'], 1]);
});

test('unknown.not_done: the owner settles an order and its monthly amount together', async (t) => {
  const x = await payLab(t, [buys(), says('Please check.')]);
  const item = await x.keepCard();
  x.shop.answers = { state: 'unknown' };
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner');
  await x.allow();
  await until(() => states(x)[0] === 'unknown', 'unknown');
  await x.d.settled(run, 'needs_owner');
  const { store, host } = x.d;
  const id = String(x.purchases()[0]?.['id']);
  const amount = () => store.readTx((r) => spentInMonth(r, item, 'EUR', host.clock.now()));
  assert.equal(amount(), 1840);
  store.tx((tx) => host.port('actionStates').resolve(tx, id, 'failed', 'owner'));
  assert.equal(amount(), 0);
  const sent = (await x.d.phone.call('GET', '/errands')) as unknown as {
    errands: { purpose: string; resolved: string }[];
  };
  assert.equal(sent.errands[0]?.resolved, 'not_arrived');
  assert.match(sent.errands[0]?.purpose ?? '', /not paid/i);
  assert.equal(x.shop.presses, 1);
});

test('never.nothing: a card that no bot may use is not there', async (t) => {
  const x = await payLab(t, [buys(), says('You keep no card for me.')]);
  await x.owner.choose(await x.keepCard(), 'never', null);
  assert.equal(await x.d.ask(await x.d.thread(), ASK), 'succeeded', last(x));
  assert.match(x.heard(), /the vault has no card that you may use/);
  assert.deepEqual([x.waiting(), x.shop.typed], [0, []]);
});

test('daemon.checkout: a daemon that dies after the press presses no second time, and says that nobody knows', async (t) => {
  const x = await payLab(t, [buys()]);
  await x.keepCard();
  const run = await send(x);
  assert.equal(await x.d.settled(run), 'needs_owner', last(x));
  const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  x.shop.pressed = () => {
    arrived.resolve();
    return go.promise;
  };
  await x.allow();
  await arrived.promise;
  // What a kill in this moment leaves behind. Whatever this daemon still writes is not a part of it.
  const { database } = dataDir(x.d.root);
  await x.d.store.snapshotInto(`${database}.crash`);
  go.resolve();
  await x.d.stop();
  for (const tail of ['-wal', '-shm']) rmSync(`${database}${tail}`, { force: true });
  copyFileSync(`${database}.crash`, database);
  rmSync(`${database}.crash`);

  const next = await payLab(t, [buys(), says('I do not know whether it was paid.')], {
    again: x,
    shop: x.shop,
  });
  await next.d.host.settled(['checkout']);
  await next.d.settled(run, 'needs_owner');
  assert.deepEqual(states(next), ['unknown']);
  assert.equal(x.shop.presses, 1);
  assert.deepEqual(numberIn(next), []);
  // It counts for the month as long as nobody knows.
  assert.equal(next.d.rows("SELECT sum(total) AS n FROM purchases WHERE state = 'unknown'")[0]?.['n'], 1840);
});
