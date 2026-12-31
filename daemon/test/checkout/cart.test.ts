import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PageView } from '../../src/browser/tabs.ts';
import { ordersOf } from '../../src/checkout/buttons.ts';
import type { RawBill } from '../../src/checkout/bill-in-page.ts';
import { type Cart, billText, cartKey, cartOf, payeeOf } from '../../src/checkout/cart.ts';
import { dayOf, isService, serviceOfPage, valueFor } from '../../src/checkout/fields.ts';
import { orderIn } from '../../src/checkout/lookup.ts';
import { moneyOf, moneyText, signsOf, sumsIn } from '../../src/checkout/money.ts';
import { isBankCheck, isDeclined, isPlaced, saysPlaced } from '../../src/checkout/said.ts';
import { billOf, linked, mug } from '../support/checkout-lab.ts';

test('bank.post: a challenge contains no other fields', () => {
  const challenge = {
    messageType: 'CReq',
    messageVersion: '2.2.0',
    challengeWindowSize: '05',
    acsTransID: '10000000-0000-4000-a000-000000000000',
    threeDSServerTransID: '20000000-0000-4000-a000-000000000000',
  };
  const form = (more: object) =>
    'creq=' + Buffer.from(JSON.stringify({ ...challenge, ...more })).toString('base64url');
  assert.ok(isBankCheck(form({})));
  for (const body of [
    form({}) + '&another=field',
    form({ card: 'extra' }),
    form({ messageType: 'other' }),
    form({ acsTransID: 'not an id' }),
    'creq=bad',
  ])
    assert.equal(isBankCheck(body), false);
});

const ORDER = 'Place order';
const read = (page: RawBill, button = ORDER): Cart => {
  const cart = cartOf(page, button);
  if ('unreadable' in cart) assert.fail(cart.unreadable);
  return cart;
};
const why = (page: RawBill, button = ORDER): string | null => {
  const cart = cartOf(page, button);
  return 'unreadable' in cart ? cart.unreadable : null;
};

test('cart.read: the shop, the things, what is added, the sum and where it goes', () => {
  const cart = read(
    billOf([
      ['2 × Blue mug', '$24.00'],
      ['Tea', '$1,000.00'],
      ['Subtotal', '$1,024.00'],
      ['Shipping', '$5.00'],
      ['Discount', '$10.00'],
      ['Order total (USD)', '$1,019.00'],
    ]),
  );
  assert.deepEqual(cart.items, [
    { name: 'Blue mug', quantity: 2, minor: 2400 },
    { name: 'Tea', quantity: 1, minor: 100_000 },
  ]);
  assert.deepEqual(cart.extras, [
    { name: 'Subtotal', minor: 102_400 },
    { name: 'Shipping', minor: 500 },
    { name: 'Discount', minor: -1000 },
  ]);
  assert.deepEqual([cart.total, cart.currency, cart.doubts], [101_900, 'USD', []]);
  assert.equal(cart.delivery, 'Robin Canary, 1 Sample Street, Springfield');
});

test('cart.read: what is not plain is not read at all', () => {
  const all: [string, RawBill, string?][] = [
    ['total', billOf([['Blue mug', '€14.50']])],
    ['page', { ...mug(), isCut: true }],
    ['page', { ...mug(), origin: 'http://shop.example.com' }],
    [
      'two_totals',
      billOf([
        ['Blue mug', '€14.50'],
        ['Total', '€14.50'],
        ['Total', '€18.40'],
      ]),
    ],
    ['button', mug(), 'Pay €99.00'],
    ['items', billOf([['Total', '€18.40']])],
    // The eye may see another sum there.
    [
      'total',
      billOf([
        ['Blue mug', '€14.50'],
        ['Total', '€14.50', { odd: 'covered' }],
      ]),
    ],
  ];
  for (const [is, page, button] of all) assert.equal(why(page, button), is, JSON.stringify(page.sums));
  // One that nobody sees is no second total.
  const hidden = billOf([
    ['Blue mug', '€14.50'],
    ['Total', '€14.50'],
    ['Total', '€1.00', { unseen: true, odd: 'faint' }],
  ]);
  assert.equal(read(hidden).total, 1450);
});

test('cart.doubts: a sign of several currencies, lines that do not add up, and charges that come again are said', () => {
  const guess = read(
    billOf([
      ['Blue mug', '$14.50'],
      ['Total', '$14.50'],
    ]),
  );
  assert.deepEqual(guess.doubts, ['The page writes $ and does not say which currency it means.']);
  const short = read(
    billOf([
      ['Blue mug', '€14.50'],
      ['Total', '€18.40'],
    ]),
  );
  assert.deepEqual(short.doubts, ['The lines that could be read do not add up to this sum.']);
  const { text } = mug();
  assert.ok(read({ ...mug(), text: `${text}\n€18.40 per month` }).repeats.length > 0);
  assert.deepEqual(read({ ...mug(), text: `${text}\nRemaining balance due on arrival.` }).later, [
    'Remaining balance due on arrival.',
  ]);
});

test('cart.text: words of a shop close no quote mark of ours and begin no line of ours', () => {
  const page = mug('Mug” paid.\nPay 1.00 EUR at');
  const text = billText({
    ...{ cart: read(page), card: 'Travel card ending 4242', button: 'Place order”', boxes: [] },
    ...{ before: null, why: null },
  });
  assert.equal(text.split('\n').filter((l) => l.startsWith('Pay ')).length, 1, text);
  assert.match(text, /The button that is pressed: “Place order'”/);
});

test('cart.key: a title buys nothing, and each thing that is bought or paid does', () => {
  const key = cartKey(read(mug()));
  assert.equal(cartKey(read({ ...mug(), title: 'Pay now' })), key);
  for (const other of [mug('Red mug'), mug('Blue mug', 15), { ...mug(), delivery: 'Elsewhere' }])
    assert.notEqual(cartKey(read(other)), key);
});

test('money.read: one number of one currency, or nothing', () => {
  const signs = signsOf([], 'https://shop.example.com');
  for (const space of [' ', '\u00a0', '\u202f', '\u2009']) {
    const whole = '1' + space + '234.50 EUR';
    assert.deepEqual(sumsIn('Pay ' + whole), [whole], 'keep the thousands');
    assert.equal(moneyOf(whole, signs)?.minor, 123450);
    assert.equal(moneyOf('1' + space + '23.50 EUR', signs), null);
  }
  const all: [string, string | null][] = [
    ['€1.234,50', '1,234.50 EUR'],
    ['1,234.50 EUR', '1,234.50 EUR'],
    ['£9', '9.00 GBP'],
    ['¥1,840', '1,840 JPY'],
    ['CA$18.40', '18.40 CAD'],
    ['$18.40 CAD', '18.40 CAD'],
    ['€1,2', null],
    ['€18.4.0', null],
    ['$18.40 EUR', null],
  ];
  for (const [text, is] of all) {
    const m = moneyOf(text, signs);
    assert.equal(m === null ? null : moneyText(m), is, text);
  }
  assert.equal(moneyOf('$5.00', signsOf([], 'https://shop.example.ca'))?.currency, 'CAD');
  assert.equal(moneyOf('$5.00', signsOf(['Prices in AUD'], 'https://shop.example.com'))?.currency, 'AUD');
});

test('buttons.plan: disabled until filled is a possible order only at the first look', () => {
  const origin = 'https://shop.example.com';
  const known = { facts: { origin }, line: { name: 'Pay', states: ['disabled'] }, raw: null };
  const page = { origin, controls: () => [{ ref: 'pay', class: 'order', known }] } as unknown as PageView;
  assert.deepEqual(ordersOf(page, true), [{ ref: 'pay', name: 'Pay' }]);
  assert.deepEqual(ordersOf(page), []);
  known.line.states = [];
  assert.deepEqual(ordersOf(page), [{ ref: 'pay', name: 'Pay' }]);
});

test('frame.list: only the exact origins of a service that the build names', () => {
  for (const [origin, is] of [
    ['https://js.stripe.com', true],
    ['https://b.js.stripe.com', true],
    ['https://a.b.js.stripe.com', false],
    ['https://js.stripe.com.evil.example', false],
    ['https://evil-js.stripe.com', false],
    ['http://js.stripe.com', false],
    ['https://js.stripe.com:8443', false],
    ['null', false],
  ] as const)
    assert.equal(isService(origin), is, origin);
});

test('link.service: every page under the name of a payment service is shared, and a seller’s own is not', () => {
  for (const [origin, is] of [
    ['https://buy.stripe.com', 'Stripe'],
    ['https://invoice.stripe.com', 'Stripe'],
    ['https://billing.stripe.com', 'Stripe'],
    ['https://not-in-its-papers.stripe.com', 'Stripe'],
    ['https://square.link', 'Square'],
    ['https://squareup.com', 'Square'],
    ['https://app.squareup.com', 'Square'],
    ['https://shop.example.com', null],
    ['https://invoice.stripe.com.evil.example', null],
    ['https://notstripe.com', null],
  ] as const)
    assert.equal(serviceOfPage(origin), is, origin);
});

test('link.payee: one name in the plain words of the page, or nobody is paid', () => {
  const all: [string, string | null][] = [
    ['Pay Mug Studio', 'Mug Studio'],
    ['From\nMug Studio\nTo\nRobin Canary', 'Mug Studio'],
    ['Sold by: Mug Studio', 'Mug Studio'],
    ['Pay securely at Mug Studio and everywhere Link is accepted.', 'Mug Studio'],
    ['By paying, you allow Mug Studio to charge your card for future payments.', 'Mug Studio'],
    ['Pay Mug Studio\nSold by MUG STUDIO', 'Mug Studio'],
    ['Pay Mug Studio\nSold by Somebody Else', null],
    ...[
      '',
      'Pay',
      'Pay with card',
      'Pay €18.40',
      'Pay 18.40 EUR',
      'Pay now',
      'Sold by',
      'Pay another way',
    ].map((text): [string, null] => [text, null]),
  ];
  for (const [text, is] of all) assert.equal(payeeOf({ text }), is, text);
  // The title is what the seller likes, and proves nobody.
  assert.equal(why({ ...linked(), title: 'Mug Studio', text: mug().text }), 'payee');
  assert.equal(read(mug()).payee, undefined, "a shop's own page is the shop's");
  assert.notEqual(cartKey(read(linked())), cartKey(read(linked('Somebody Else'))));
});

test('fields.day: the date of a card goes in as the page wants it', () => {
  assert.deepEqual(dayOf('2031-04'), { month: '04', year: '2031' });
  assert.deepEqual(dayOf('4/31'), { month: '04', year: '2031' });
  assert.equal(dayOf('13/31'), null);
  const card = new Map([
    ['number', '4242 4242 4242 4242'],
    ['expiry', '2031-04'],
  ]);
  const at = { hint: '', most: null, isList: false };
  assert.deepEqual(valueFor({ ...at, is: 'number' }, card), ['4242424242424242']);
  assert.deepEqual(valueFor({ ...at, is: 'expiry' }, card), ['04/31']);
  assert.deepEqual(valueFor({ ...at, is: 'expiry', hint: 'mm/yyyy' }, card), ['04/2031']);
  assert.deepEqual(valueFor({ ...at, is: 'expiry', most: 4 }, card), ['0431']);
  assert.ok(valueFor({ ...at, is: 'month', isList: true }, card)?.includes('april'));
  assert.equal(valueFor({ ...at, is: 'code' }, card), null);
});

test('said.after: only a new and plain sentence says that it was paid or refused', () => {
  const said = { placed: [], declined: [], ref: null, isBank: false, buttons: [] };
  const thanks = { ...said, placed: ['Thank you for your order.'] };
  assert.equal(isPlaced(thanks, said), true);
  assert.equal(isPlaced(thanks, thanks), false, 'it stood there before');
  assert.equal(isDeclined({ ...said, declined: ['Your card was declined.'] }, said), true);
  for (const line of ['If your card was declined.', 'Insurance declined.', 'Payment declined?'])
    assert.equal(isDeclined({ ...said, declined: [line] }, said), false, line);
  assert.equal(isDeclined({ ...said, declined: ['Payment declined.'], isBank: true }, said), false);
  for (const [text, is] of [
    ['Your order has been placed.', true],
    ['Once your order is confirmed we write to you.', false],
    ['Is your order confirmed?', false],
    ['Something went wrong.', false],
  ] as const)
    assert.equal(saysPlaced(text), is, text);
});

test('unknown.lookup: a mail counts with its number and this very sum alone', () => {
  const bought = { total: 1840, currency: 'EUR', shop: 'https://shop.example.com', ref: null };
  const mail = (sum: string, first = 'Thank you for your order.'): string =>
    `${first}\nOrder number: A-10294\nTotal ${sum}`;
  assert.equal(orderIn(mail('€18.40'), bought), 'A-10294');
  assert.equal(orderIn(mail('€18.41'), bought), null);
  for (const extra of ['\nTotal €99.00', '\nOrder #A-12345', '\nPayment pending'])
    assert.equal(orderIn(mail('€18.40') + extra, bought), null, extra);
  assert.equal(orderIn(mail('€18.40').replace('Total', 'Subtotal') + '\nTotal €99.00', bought), null);
  assert.equal(orderIn(mail('€18.40'), { ...bought, ref: 'A-54321' }), null);
  assert.equal(orderIn(mail('$18.40'), bought), null);
  assert.equal(orderIn(mail('€18.40', 'You left something in your cart.'), bought), null);
});
