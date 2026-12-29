import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysIn, oneDay } from '../../src/finders/days.ts';
import {
  amountsIn,
  dayBeside,
  isEnglish,
  isQuestion,
  oneAmount,
  ownPart,
  parcelsIn,
  referenceIn,
  trackingIn,
  withoutAsides,
} from '../../src/finders/text.ts';

/** A Monday. */
const TODAY = '2027-01-18';
const day = (text: string): string | null => oneDay(text, TODAY);

test('finders.days: a day in digits or by a name, and none that could be two', () => {
  for (const [text, is] of [
    ['due 2027-02-05', '2027-02-05'],
    ['due on 5 February', '2027-02-05'],
    ['due February 5th, 2027', '2027-02-05'],
    ['pay by 05.02.2027', '2027-02-05'],
    ['by 25/02/2027', '2027-02-25'],
    ['by 02/25/2027', '2027-02-25'],
    ['on Friday', '2027-01-22'],
    ['tomorrow', '2027-01-19'],
    ['next Monday', '2027-01-25'],
    ['in 2 weeks', '2027-02-01'],
    ['within 14 days', '2027-02-01'],
    ['by the end of the week', '2027-01-22'],
    ['by the end of the month', '2027-01-31'],
    ['5 February, that is Friday, 5 February', '2027-02-05'],
    // The third of April, or the fourth of March.
    ['by 03/04/2027', null],
    ['between 5 February and 8 February', null],
    ['31.02.2027', null],
    ['version 2.4.1', null],
    ['the year 2041', null],
    ['no day here, and it is not sunny', null],
  ] as const)
    if (text.startsWith('5 February, that')) assert.equal(daysIn(text, TODAY).length, 3, text);
    else assert.equal(day(text), is, text);
});

test('finders.days: without a year it is the nearest one, before or behind', () => {
  assert.equal(day('12 December'), '2026-12-12');
  assert.equal(day('12 March'), '2027-03-12');
});

test('finders.amounts: both ways of writing cents, and nothing without a currency', () => {
  const minor = (text: string): (number | string)[] => amountsIn(text).flatMap((x) => [x.minor, x.currency]);
  assert.deepEqual(minor('Total: €1,234.50'), [123450, 'EUR']);
  assert.deepEqual(minor('Total 1.234,50 EUR'), [123450, 'EUR']);
  assert.deepEqual(minor('$49'), [4900, 'USD']);
  assert.deepEqual(minor('call 555 1234 about 12 of them'), []);
  assert.equal(oneAmount('EUR 10.00, that is €10.00')?.minor, 1000);
  assert.equal(oneAmount('€10.00 or €12.00'), null);
});

test('finders.numbers: a reference has a digit, and a parcel a check digit that holds', () => {
  assert.equal(referenceIn('Invoice no. INV-20931 is ready', TODAY), 'INV-20931');
  assert.equal(referenceIn('Invoice attached', TODAY), null);
  assert.equal(referenceIn('invoice 2027-01-18', TODAY), null);
  assert.deepEqual(parcelsIn('1Z999AA10123456784 and RB123456785GB'), [
    '1Z999AA10123456784',
    'RB123456785GB',
  ]);
  assert.deepEqual(parcelsIn('1Z999AA10123456785 and RB123456784GB'), []);
});

test('finders.numbers: the number of an account or a customer names no bill, and a day beside its word is the one meant', () => {
  for (const text of ['Account no. 40012345', 'Customer number: 40012345', 'Policy number 7781203'])
    assert.equal(referenceIn(text, TODAY), null, text);
  assert.equal(trackingIn('Tracking number: ZX81200447123'), 'ZX81200447123');
  assert.equal(trackingIn('Your parcel is on its way'), undefined);
  const beside = (text: string): string | null => dayBeside(text, ['due'], TODAY);
  assert.equal(beside('Written on 10 January 2027, due on 5 February 2027'), '2027-02-05');
  assert.equal(beside('Due on 5 February or 9 February 2027'), null, 'a choice of two');
  assert.equal(withoutAsides('Pay now. If you have already paid, please ignore this.').trim(), 'Pay now.');
});

test('finders.lang_detect: long texts of other languages are not given to the word lists', () => {
  assert.ok(isEnglish('Could you send me the plan for the new house when you have the time?'));
  assert.ok(isEnglish('See you!'), 'a short one counts as English');
  assert.ok(!isEnglish('你来吗?') && !isEnglish('Придёшь завтра?'), 'not in another script');
  assert.ok(isEnglish('') && isEnglish('👍 12:30'));
  assert.ok(!isEnglish('kannst du mir bitte den plan für das neue haus schicken wenn du zeit hast?'));
  assert.ok(!isEnglish('por favor envíame los planos de la casa nueva cuando tengas tiempo, gracias'));
});

test('finders.own_part: what was passed on or stands under the signature is not theirs', () => {
  assert.equal(ownPart('Here.\n---------- Forwarded message ---------\nI will pay.').trim(), 'Here.');
  assert.equal(ownPart('Yes.\n-- \nI will call you').trim(), 'Yes.');
  assert.ok(isQuestion('Can you come?'));
  assert.ok(!isQuestion('See https://shop.example/a?b=1') && !isQuestion('Come.'));
});
