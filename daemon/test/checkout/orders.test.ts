import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountLink, orderAmong, ordersLink } from '../../src/checkout/orders.ts';
import { linesOf } from '../../src/tasks/lookup/page.ts';

const SHOP = 'https://shop.example.com';
const BOUGHT = {
  ...{ total: 1840, currency: 'EUR', shop: SHOP, ref: null as string | null },
  createdAt: Date.UTC(2026, 11, 28, 15),
};
const among = (outline: string, o: Partial<Parameters<typeof orderAmong>[2]> = {}, bought = BOUGHT) =>
  orderAmong(linesOf(outline), bought, {
    ...{ zone: 'UTC', others: new Set<string>(), hasTwin: false, isCut: false },
    ...o,
  });

/** Each order in a part of its own. */
const LIST = `heading "Your orders"
listitem
  text: Order number A-10294
  text: December 28, 2026
  text: Total €18.40
  link "Cancel order" </orders/A-10294/cancel>
listitem
  text: Order number A-10100
  text: December 2, 2026
  text: Total €18.40`;
/** One after the other, with the number behind the day and the sum. */
const FLAT = `heading "Your Orders"
text: Order placed
text: Dec 28, 2026
text: Total
text: €18.40
text: Order # 114-5550001-1234567
link "Blue mug" </p/1>
text: Order placed
text: Nov 3, 2026
text: Total
text: €60.00
text: Order # 114-5550001-7654321
link "Lamp" </p/2>`;

test('orders.found: a new number, this very sum and this day are one order, however the shop writes its list', () => {
  assert.deepEqual(among(LIST), { state: 'order', ref: 'A-10294' });
  assert.deepEqual(among(FLAT), { state: 'order', ref: '114-5550001-1234567' });
  for (const day of ['28 Dec 2026', '2026-12-28', '28.12.2026', '12/28/26', '28th December'])
    assert.equal(among(LIST.replace('December 28, 2026', day)).state, 'order', day);
  const only = 'text: Order number A-10294\ntext: Dec 28\ntext: Total €18.40';
  assert.deepEqual(among(only), { state: 'order', ref: 'A-10294' });
  // The shop had given the number before the answer was lost, so the day need not stand there.
  const noDay = LIST.replace('December 28, 2026', 'Being packed');
  assert.deepEqual(among(noDay, {}, { ...BOUGHT, ref: 'A-10294' }), { state: 'order', ref: 'A-10294' });
});

test('orders.not_it: another sum, day or purchase, an order without its money and two that fit prove nothing', () => {
  const state = (outline: string, o = {}): string => among(outline, o).state;
  assert.equal(state(LIST.replace('December 28, 2026', 'December 20, 2026')), 'unclear');
  assert.equal(state(LIST.replace('December 28, 2026', 'December 28, 2025')), 'unclear');
  assert.equal(state(LIST, { others: new Set(['A-10294']) }), 'unclear');
  assert.equal(state(LIST, { hasTwin: true }), 'unclear');
  assert.equal(state(LIST, { isCut: true }), 'unclear');
  assert.equal(state(LIST.replace('December 28', 'December 27')), 'unclear');
  assert.equal(state(LIST.replace('Total €18.40', 'Subtotal €18.40\n  text: Total €90.00')), 'unclear');
  assert.equal(among(LIST, {}, { ...BOUGHT, ref: 'A-11110' }).state, 'unclear');
  for (const s of ['Cancelled', 'Payment pending', 'Refunded'])
    assert.equal(
      state(LIST.replace('Total €18.40\n  link', `Total €18.40\n  text: ${s}\n  link`)),
      'unclear',
      s,
    );
  assert.equal(state(LIST.replace('December 2, 2026', 'December 28, 2026')), 'unclear', 'two fit');
});

test('orders.absent: only a whole page of orders without this sum says that it is not there', () => {
  const state = (outline: string, o = {}): string => among(outline, o).state;
  const others = LIST.replaceAll('€18.40', '€60.00');
  assert.equal(state(others), 'absent');
  assert.equal(state(others, { isCut: true }), 'unclear');
  assert.equal(state(`${others}\ntext: Pending €18.40`), 'unclear');
  assert.equal(state('text: You have not placed any orders yet.'), 'absent');
  assert.equal(state('heading "Something went wrong"'), 'unclear');
});

test('orders.link: only a link with the whole name of such a page is opened, and only at the shop', () => {
  const link = (name: string, url = '/account/orders'): string | null =>
    ordersLink(linesOf(`link "${name}" <${url}>`), `${SHOP}/`);
  for (const name of [
    'Orders',
    'Your Orders',
    'My orders (3)',
    'Order history',
    'Returns & Orders',
    'View all orders',
  ])
    assert.equal(link(name), `${SHOP}/account/orders`, name);
  for (const name of [
    'Cancel orders',
    'Order again',
    'Order now',
    'Track my order',
    'Reorder',
    'Orders over €50 ship free',
  ])
    assert.equal(link(name), null, name);
  assert.equal(link('Orders', 'https://other.example.org/orders'), null);
  assert.equal(link('Orders', 'javascript:void(0)'), null);
  assert.equal(accountLink(linesOf('link "My account" </account>'), `${SHOP}/`), `${SHOP}/account`);
});
