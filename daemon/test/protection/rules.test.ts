import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLikeAddress, likenessOf, likenessOfAddress, nameKey } from '../../src/protection/look-alike.ts';
import { lookAt } from '../../src/protection/true-kind.ts';
import { falseLink, wantsIn } from '../../src/protection/wants.ts';
import { TEST_FILE } from '../support/harmless-files.ts';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const from = (hex: string, more = 0): Uint8Array =>
  Buffer.concat([Buffer.from(hex, 'hex'), Buffer.alloc(more)]);
test('protection.like: an address that looks like a known one is told from one that is simply another', () => {
  const known = 'ann.lee@northbank.example';
  for (const x of [
    ...['ann.lee@n0rthbank.example', 'ann.lee@northbamk.example', 'ann.lee@northbank-help.example'],
    ...['ann.lee@northbank.test', 'ann.lee@northbank.example.evil.test', 'annlee@northbank.example'],
    ...['ann.lee@xn--nrthbank-nbh.example', 'ann.1ee@northbank.example', 'ann.lee@nortbhank.example'],
  ])
    assert.equal(isLikeAddress(x, known), true, x);
  for (const x of [
    ...[
      known,
      'ANN.LEE@northbank.example',
      'bob.ray@northbank.example',
      'anna.lee@northbank.example',
      'ann.lee@mail.northbank.example',
    ],
    ...['ann.lee@river.example', 'sam@garden.example'],
  ])
    assert.equal(isLikeAddress(x, known), false, x);
  assert.equal(
    isLikeAddress(['zoe', 'gmial.com'].join('@'), ['ann', 'gmail.com'].join('@')),
    false,
    'a public place says nothing of two people',
  );
  assert.equal(likenessOf('shop.example', 'shoe.example'), null, 'short names are other words');
  assert.equal(nameKey('Lee, Ann'), nameKey('ann lee'));
  assert.equal(nameKey('Ann'), null);
});

test('protection.like: a firm with the same word in its name is odd only where something is wanted', () => {
  const known = 'ann.lee@northbank.example';
  for (const x of ['events@northbank-arena.example', 'info@northbank.test'])
    assert.equal(likenessOfAddress(x, known), 'named', x);
  for (const x of ['info@n0rthbank.example', 'info@northbamk.example', 'ann.lee@northbank.test'])
    assert.equal(likenessOfAddress(x, known), 'drawn', x);
  const link = 'See https://northbank-arena.example/july';
  assert.equal(falseLink(link, ['northbank.example']), null);
  assert.equal(falseLink(link, ['northbank.example'], true)?.host, 'northbank-arena.example');
  assert.deepEqual(wantsIn('', 'The account number has not changed.'), []);
  assert.deepEqual(wantsIn('', "Our bank details didn't change."), []);
});

test('protection.wants: what a text wants is told, and an ordinary one wants nothing', () => {
  const wants = (s: string): string[] => wantsIn('', s);
  assert.deepEqual(wants('Please send me the verification code you just got.'), ['code']);
  assert.deepEqual(wants('What is your password?'), ['code']);
  assert.deepEqual(wants('Our bank details have changed. Please use the new IBAN below.'), ['bank']);
  assert.deepEqual(wants('I need you to wire $4,000 today, do not call me.'), ['money']);
  assert.deepEqual(wants('Your account is locked. Sign in at https://bank.example/x'), ['sign_in']);
  for (const s of [
    'Your code is 123456. Never share this code with anyone.',
    'Lunch on Friday? I can send the notes before.',
    'The invoice for May is attached. Payment is due in 30 days.',
    'Here is the new agenda for the bank holiday.',
  ])
    assert.deepEqual(wants(s), [], s);
  assert.deepEqual(falseLink('see https://n0rthbank.example/login', ['northbank.example']), {
    ...{ host: 'n0rthbank.example', like: 'northbank.example' },
  });
  assert.equal(falseLink('see https://www.northbank.example/a', ['northbank.example']), null);
});

test('protection.kind: a file is what its bytes say, and an honest one passes', () => {
  const is = (name: string, data: Uint8Array): [string, boolean] => {
    const { kind, isDisguised } = lookAt(name, data);
    return [kind, isDisguised];
  };
  assert.deepEqual(is('invoice.pdf', from('cffaedfe', 60)), ['program', true]);
  assert.deepEqual(is('photo.jpg', text('#!/bin/sh\necho hello\n')), ['script', true]);
  assert.deepEqual(is('invoice.pdf.command', text('echo hello')), ['script', true]);
  assert.deepEqual(is('notes.zip', from('cffaedfe', 60)), ['program', true]);
  assert.deepEqual(is('sum.xlsx', Buffer.concat([from('504b0304', 30), text('xl/vbaProject.bin')])), [
    'macros',
    true,
  ]);
  assert.deepEqual(is('readme.txt', TEST_FILE), ['test_virus', true]);
  assert.deepEqual(is('tool.command', text('#!/bin/sh\n')), ['script', false]);
  assert.deepEqual(is('app.dmg', from('00', 600)), ['disk_image', false]);
  for (const [name, data] of [
    ['report.pdf', text('%PDF-1.7')],
    ['MZ.txt', text(`MZ is how my notes begin. ${'word '.repeat(20)}`)],
    ['sheet.xlsx', from('504b0304', 90)],
    ['photo.png', from('89504e470d0a1a0a', 40)],
    ['list.csv', text('a,b\n1,2\n')],
  ] as const)
    assert.deepEqual(is(name, data), ['other', false], name);
  assert.equal(lookAt('photo.png', text('%PDF-1.7')).mediaType, 'application/pdf');
});
