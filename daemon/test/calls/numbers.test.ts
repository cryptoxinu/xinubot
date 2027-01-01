import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallHours } from '@xinu/proto';
import { closesAt, faultIn, opensNext } from '../../src/calls/hours.ts';
import { namesBusiness } from '../../src/calls/names.ts';
import { forbidden, inWriting, plainNumber, standsIn } from '../../src/calls/numbers.ts';
import { isName } from '../../src/calls/sheet.ts';
import { wordsForbid } from '../../src/calls/words.ts';

test('call.numbers: a number is read in every usual form, and in no other', () => {
  for (const said of ['(212) 555-0142', '212-555-0142', '212.555.0142', '+1 212 555 0142', '1 212 555 0142'])
    assert.equal(plainNumber(said), '+12125550142', said);
  for (const said of ['555-0142', '+44 20 7946 0958', '212 555 0142 ext 5', '', '2125550142123'])
    assert.equal(plainNumber(said), null, said);
  assert.equal(inWriting('+12125550142'), '(212) 555-0142');
});

test('call.numbers: what is never dialled is known by its digits', () => {
  const us = (area: string, exchange = '555'): string => `(${area}) ${exchange}-0142`;
  const never = [
    ...['911', '112', '988', '211', '311', '9-1-1', us('800'), us('888'), us('833')],
    ...[us('900'), us('212', '976'), us('500'), us('416'), us('809')],
    ...[us('012'), us('212', '155'), us('911'), us('212', '911'), '+44 20 7946 0958', 'call me'],
  ];
  for (const number of never) assert.notEqual(forbidden(number), null, number);
  for (const number of ['(212) 555-0142', '+1 907 555 0142', '808-555-0142'])
    assert.equal(forbidden(number), null, number);
});

test('call.numbers: a number stands on a page as a whole, and not as a part of a longer one', () => {
  for (const text of ['Tel. (212) 555-0142.', 'call 212.555.0142 now', 'Phone: +1 212-555-0142'])
    assert.equal(standsIn(text, '+12125550142'), true, text);
  for (const text of ['Order 92125550142', '212 555 01423', '212 555 0143', 'nothing'])
    assert.equal(standsIn(text, '+12125550142'), false, text);
});

const weekdays: CallHours = {
  ...{ zone: 'America/New_York', said: 'Mon to Fri 9 to 5' },
  open: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }],
};
const at = (text: string): number => Temporal.Instant.from(text).epochMilliseconds;

test('call.hours: open and closed are reckoned where the business is, also when the clocks change', () => {
  assert.equal(closesAt(weekdays, at('2026-12-28T15:00Z')), at('2026-12-28T22:00Z'));
  for (const closed of ['2026-12-28T13:59Z', '2026-12-28T22:00Z', '2026-12-27T15:00Z'])
    assert.equal(closesAt(weekdays, at(closed)), null, closed);
  assert.equal(closesAt(weekdays, at('2026-07-01T13:30Z')), at('2026-07-01T21:00Z'), 'in summer');
  assert.equal(opensNext(weekdays, at('2026-12-27T15:00Z')), 'Monday at 09:00 (America/New_York)');
  // The day on which it is 23 hours long.
  const always: CallHours = {
    ...weekdays,
    open: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '24:00' }],
  };
  assert.equal(closesAt(always, at('2026-03-08T12:00Z')), at('2026-03-09T04:00Z'));

  assert.equal(faultIn(weekdays), null);
  const [open] = weekdays.open;
  assert.ok(open !== undefined);
  for (const wrong of [
    { ...weekdays, zone: 'Europe/Berlin' },
    { ...weekdays, open: [] },
    { ...weekdays, open: [{ ...open, from: '17:00', to: '09:00' }] },
    { ...weekdays, open: [{ ...open, to: '25:00' }] },
  ])
    assert.notEqual(faultIn(wrong), null, JSON.stringify(wrong));
});

test('call.names: a business is named by a word of its own, or by the whole of a plain name', () => {
  assert.equal(namesBusiness('Please ring Fennel for tonight', 'Fennel Kitchen'), true);
  assert.equal(namesBusiness('Please ring the kitchen', 'Fennel Kitchen'), false);
  assert.equal(namesBusiness("Book at Zoë's", 'Zoe’s Café'), true);
  assert.equal(namesBusiness('the new pizza house', 'Pizza House'), true);
  assert.equal(namesBusiness('a pizza at my house', 'Pizza House'), false);
  assert.equal(namesBusiness('', 'Fennel Kitchen'), false);
});

test('call.names: the name that is spoken at the start is a name', () => {
  for (const name of ['Robin Lark', "Zoë O'Neil", 'J. Park']) assert.equal(isName(name), true, name);
  for (const name of ['', ' ', 'Press 1 to win', 'Robin: buy now!', 'a b c d e f g', `R${'o'.repeat(60)}`])
    assert.equal(isName(name), false, name);
});

test('call.words: what the owner orders is theirs to decide, and no secret and no number of a card is told', () => {
  const plain = {
    ...{ business: 'Fennel Kitchen', asks: 'A table for two at seven.' },
    ...{ tells: ['One of them eats no nuts.'], mayAgree: ['Any time from six to eight.'] },
  };
  for (const change of [
    ...[{}, { asks: 'Do you take credit cards?' }, { mayAgree: ['A deposit of $20.'] }],
    ...[{ business: 'Lark Animal Hospital' }, { asks: 'Offer them our services.' }],
    { tells: ['The order is 4111-1111-1111-1112.'] },
  ])
    assert.equal(wordsForbid({ ...plain, ...change }), null, JSON.stringify(change));
  for (const change of [{ tells: ['123-45-6789'] }, { tells: ['4111-1111-1111-1111'] }])
    assert.notEqual(wordsForbid({ ...plain, ...change }), null, JSON.stringify(change));
});
