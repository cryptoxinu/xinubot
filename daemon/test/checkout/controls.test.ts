import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { type RawBill, readBill } from '../../src/checkout/bill-in-page.ts';

// The isolated page function, with just the controls, no prices to lay out.
const radio = (name: string, value: string, title: string, aria = '') => ({
  tagName: 'INPUT',
  type: 'radio',
  id: '',
  checked: true,
  name,
  textContent: '',
  labels: [{ textContent: title }],
  getAttribute: (key: string) => (key === 'value' ? value : key === 'aria-label' ? aria : null),
});
function bill(...controls: ReturnType<typeof radio>[]): RawBill {
  class Document {
    get body() {
      return { tagName: 'BODY', innerText: '', checkVisibility: () => true };
    }
    get title() {
      return 'Checkout';
    }
    querySelectorAll() {
      return controls;
    }
  }
  const origin = 'https://shop.example.com';
  return runInNewContext('(' + String(readBill) + ')({codes:[]})', {
    Document,
    document: new Document(),
    origin,
    location: { origin, pathname: '/pay', search: '', hash: '' },
  }) as RawBill;
}

test('method.delivery: delivery years and shipping codes are not payment choices', () => {
  const shipping = radio('shipping', '1234', 'Delivery in 2027');
  const method = radio('payment_method', 'new_card', 'New card');
  assert.equal(bill(shipping).requiresNewCard, undefined);
  assert.equal(bill(shipping).method, undefined);
  assert.equal(bill(shipping, method).method, bill(method).method);
  assert.equal(bill(radio('method', 'express', 'Shipping in 2027')).method, undefined);
  assert.equal(bill(radio('delivery', '2027', 'Standard delivery'), method).requiresNewCard, undefined);
});

test('method.agree: a new card value and a different visible or spoken choice do not agree', () => {
  for (const input of [
    radio('payment_method', 'card', 'PayPal'),
    radio('payment_method', 'paypal', 'New card'),
    radio('method', 'card', 'Card', 'Wallet'),
    radio('method', 'new_card', 'Visa ending 4321'),
    radio('payment_method', 'pm_123', 'Card'),
    radio('option', 'pm_old', 'Visa ending 4321'),
    radio('method', 'existing', 'Ending in 4321'),
    {
      ...radio('method', '', ''),
      tagName: 'SELECT',
      type: 'select-one',
      selectedIndex: 0,
      options: [{ text: 'PayPal', value: 'card' }],
    },
  ])
    assert.equal(bill(input).requiresNewCard, true, input.labels[0]?.textContent);
  assert.equal(bill(radio('method', 'card', 'Card')).requiresNewCard, undefined);
  assert.equal(bill(radio('payment_method', 'new', 'New card')).requiresNewCard, undefined);
});

test('method.labels: explanatory wording and logos can accompany a card entry', () => {
  for (const label of [
    'Credit or debit card',
    'Pay by card',
    'Credit card (Visa, Mastercard)',
    'Card Visa Mastercard Amex',
  ]) {
    const choice = bill(radio('payment_method', 'card', label));
    assert.ok(choice.method, label);
    assert.equal(choice.requiresNewCard, undefined, label);
  }
  assert.equal(bill(radio('payment_method', 'option_7', 'Pay by card', 'Visa')).requiresNewCard, undefined);
  assert.equal(bill(radio('payment_method', 'card', 'Visa', 'Mastercard')).requiresNewCard, undefined);
  assert.equal(bill(radio('payment_method', 'option_7', 'Visa', 'Mastercard')).requiresNewCard, true);
});

test('method.contradiction: a stored card or another tender overrides a card entry signal', () => {
  for (const label of [
    'Visa ending 1234',
    'Visa ••••',
    'Visa ****',
    'Visa 1234',
    'Stored card',
    'Saved card',
    'Existing card',
    'Card on file',
    'PayPal',
    'Klarna',
    'Apple Pay',
    'Bank transfer',
    'Wallet',
    'Gift card',
  ]) {
    assert.equal(bill(radio('payment_method', 'card', label)).requiresNewCard, true, label);
  }
  assert.equal(bill(radio('payment_method', 'new', 'PayPal')).requiresNewCard, true);
  assert.equal(bill(radio('payment_method', 'bank_transfer', 'New card')).requiresNewCard, true);
  assert.equal(bill(radio('payment_method', 'card', 'Pay by card', 'Apple Pay')).requiresNewCard, true);
});
