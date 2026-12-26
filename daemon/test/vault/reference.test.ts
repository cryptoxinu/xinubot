import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isNumberOfAThing, isPublicNumber } from '../../src/vault/reference.ts';
import { recognise } from '../../src/vault/recognise.ts';
import { FakeReader } from '../support/fake-reader.ts';
import { vaultLab } from '../support/vault-lab.ts';

const at = (text: string, value: string) => {
  const start = text.indexOf(value);
  assert.ok(start >= 0, `${value} in ${text}`);
  return { start, end: start + value.length };
};

test('intake.parcels: the public forms are known by their check digit', () => {
  for (const s of [
    ...['1Z999AA10123456784', '1Z12345E1512345676', 'RB123456785GB', '00340434161094042557'],
    ...['9261290100130435082879', '9400 1000 0000 0000 0000 06', '114-3941689-8772232', 'TBA123456789012'],
  ])
    assert.equal(isPublicNumber(s), true, s);
  for (const s of [
    '1Z999AA10123456785',
    'RB123456789GB',
    '00340434161094042558',
    '4471',
    '5512907',
    '1234567890123456',
  ])
    assert.equal(isPublicNumber(s), false, s);
});

/** The number stands between bars. */
const THINGS = [
  ...[
    'my order number is |5512907|',
    'amazon order |114-3941689-8772232| never came',
    'dhl |4471223344| arrives today',
  ],
  ...['royal mail |7731 9920 1|', 'reference |88213374| for the claim', 'the quote is |Q-44812|'],
  ...[
    'application |7731902| is still open',
    'ikea order |1022334455|, can you check',
    '|4471223| is my order number',
  ],
  ...[
    'fedex |7712 3344 5566| is stuck',
    'invoice |INV-2027-00417| needs paying',
    'the claim number is |44-B812-90K|',
  ],
  ...['número de pedido |4471223|', 'sendungsnummer |4471223|', 'numéro de suivi |6A12345678901|'],
  ...[
    'the case number at the insurance is |90 44 12|',
    'my order code is |KX77-201|',
    'the wifi box is late, |1Z999AA10123456784|',
  ],
  ...['commit |7347430f4| is the good one', 'the digest starts with |f905325002c0ac60|'],
];
const SECRETS = [
  ...[
    'order 55120 came, the gift card in it: |PLUM-88-KITE-4|',
    'costco |111 8842 0913 55| for the online order',
  ],
  ...['the invoice from march is open and my tax id is |12-3456789|'],
  ...[
    'order 5512 and the door is |4471|',
    'the parcel locker code is |4471|',
    'parcel locker |4471|',
    'amazon pin |4471|',
  ],
  ...[
    'the code for the parcel box is |5512|',
    'order password: |trout77x|',
    'the order is late. gate |4471|',
  ],
  ...[
    'parcel is in the box, combination |4471|',
    'the amazon password is |Trout77!x|',
    '|4471| opens the parcel room',
    'the password is |1Z999AA10123456784|',
  ],
];
const split = (row: string): [string, string] => [row.replaceAll('|', ''), row.split('|')[1]!];

test('intake.parcels: a number with the word for its thing is none, and one with a word for a secret is', () => {
  for (const [text, value] of THINGS.map(split)) {
    assert.equal(isNumberOfAThing(text, at(text, value)), true, text);
    assert.deepEqual(recognise(text), [], text);
  }
  for (const [text, value] of SECRETS.map(split))
    assert.equal(isNumberOfAThing(text, at(text, value)), false, text);
});

test('intake.parcels: the reader cannot make a secret of one', async (t) => {
  const reader = new FakeReader();
  reader.sure = () => 1;
  const x = await vaultLab(t, { reader });
  for (const [text, value] of THINGS.map(split)) {
    reader.answer = () => `code => ${value}\n${value}`;
    const { messageId } = await x.say(x.g.thread(), text);
    assert.equal(x.text(messageId), text);
  }
});
