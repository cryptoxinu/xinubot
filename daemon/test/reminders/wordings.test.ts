import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { usualParts } from '../../src/reminders/dayparts.ts';
import type { DayParts, Reading } from '../../src/reminders/form.ts';
import { grammar } from '../../src/reminders/grammar.ts';

interface Row {
  say: string;
  now?: string;
  null?: true;
  [field: string]: unknown;
}
const set = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../evals/reminders/wordings/builder.json'), 'utf8'),
) as { zone: string; now: string; read: Row[]; leave: string[] };

const at = (local: string): number =>
  Temporal.PlainDateTime.from(local).toZonedDateTime(set.zone).epochMilliseconds;
const read = (say: string, now = set.now, parts: DayParts = usualParts()): Reading | null =>
  grammar.read(say, at(now), set.zone, parts);

/** A reading in the words of the list, so that a row shows what was meant. */
function flat(r: Reading | null): Record<string, unknown> {
  if (r === null) return { null: true };
  const bare = 'bare' in r && r.bare !== undefined ? { took: r.bare.took, why: r.bare.why } : {};
  if ('form' in r)
    return {
      ...{ text: r.form.text, ...r.form.when, ...bare },
      ...(r.form.nag === undefined ? {} : { nag: r.form.nag.everyMinutes }),
    };
  if ('snooze' in r)
    return {
      ...('at' in r.snooze
        ? { snooze: r.snooze.at }
        : 'place' in r.snooze
          ? { snoozePlace: r.snooze.place }
          : r),
      ...bare,
    };
  if ('change' in r) return { change: r.change, ref: r.ref, ...bare };
  if ('parts' in r) {
    const [[part, time] = []] = Object.entries(r.parts.times ?? {});
    return { part, time };
  }
  return r;
}

test('reminders.wordings: every sentence of the list is read as it was meant', () => {
  const wrong = set.read.flatMap(({ say, now, ...wanted }) => {
    const got = flat(read(say, now));
    try {
      assert.deepEqual(got, wanted);
      return [];
    } catch {
      return [{ say, ...(now === undefined ? {} : { now }), wanted, got }];
    }
  });
  assert.deepEqual(wrong, []);
});

test('reminders.wordings: a sentence with a word left over, with two meanings or in another language is left alone', () => {
  const read_ = set.leave.flatMap((say) => {
    const got = read(say);
    return got === null ? [] : [{ say, got }];
  });
  assert.deepEqual(read_, []);
  // An order that is no part of the reminder would be lost in it.
  for (const say of [
    ...['remind me at 5 to call Sam turn off the lights', 'remind me at 5 to call Sam as well as text Kim'],
    ...['remind me at 5 to call Sam → text Kim', 'remind me at 5 to call Sam/text Kim'],
  ])
    assert.equal(read(say), null, say);
  assert.notEqual(read('remind me at 5 to call Sam'), null);
});

test('reminders.bare_hour: each hour from 1 to 12, today at three times and for a named day', () => {
  const table = (now: string, day = ''): string[] =>
    Array.from({ length: 12 }, (_, i) => {
      const r = read(`remind me ${day} at ${i + 1} to call Ana`, now);
      return r !== null && 'form' in r && 'at' in r.form.when ? r.form.when.at.slice(8) : 'none';
    });
  assert.deepEqual(table('2027-01-18T06:00'), [
    ...['18T13:00', '18T14:00', '18T15:00', '18T16:00', '18T17:00', '18T18:00'],
    ...['18T07:00', '18T08:00', '18T09:00', '18T10:00', '18T11:00', '18T12:00'],
  ]);
  assert.deepEqual(table('2027-01-18T14:00'), [
    ...['19T13:00', '19T14:00', '18T15:00', '18T16:00', '18T17:00', '18T18:00'],
    ...['18T19:00', '18T20:00', '18T21:00', '18T22:00', '18T23:00', '19T12:00'],
  ]);
  assert.deepEqual(table('2027-01-18T23:30'), [
    ...['19T13:00', '19T14:00', '19T15:00', '19T16:00', '19T17:00', '19T18:00'],
    ...['19T07:00', '19T08:00', '19T09:00', '19T10:00', '19T11:00', '19T12:00'],
  ]);
  assert.deepEqual(table('2027-01-18T14:00', 'on Friday'), [
    ...['22T13:00', '22T14:00', '22T15:00', '22T16:00', '22T17:00', '22T18:00'],
    ...['22T07:00', '22T08:00', '22T09:00', '22T10:00', '22T11:00', '22T12:00'],
  ]);
});

test('reminders.bare_hour: a habit takes the other half, and a word in the sentence wins over it', () => {
  const parts = { ...usualParts(), otherHalf: [5, 9] };
  const bare = (say: string): unknown => flat(read(say, set.now, parts));
  assert.deepEqual(bare('remind me on Friday at 5 to run'), {
    ...{ text: 'Run', at: '2027-01-22T05:00', took: 'am', why: 'habit' },
  });
  assert.deepEqual(bare('remind me on Friday at 9 to run'), {
    ...{ text: 'Run', at: '2027-01-22T21:00', took: 'pm', why: 'habit' },
  });
  assert.deepEqual(bare('remind me on Friday at 5 to cook dinner'), {
    ...{ text: 'Cook dinner', at: '2027-01-22T17:00', took: 'pm', why: 'word' },
  });
});

test('reminders.dayparts: a part before its hour, inside its window and after it, also when it was moved', () => {
  const when = (say: string, now: string, parts?: DayParts): unknown => flat(read(say, now, parts))['snooze'];
  assert.equal(when('this afternoon', '2027-01-18T13:00'), '2027-01-18T15:00');
  assert.equal(when('this afternoon', '2027-01-18T15:30'), '2027-01-18T16:30');
  assert.equal(when('this afternoon', '2027-01-18T17:30'), '2027-01-18T17:44');
  assert.equal(when('this afternoon', '2027-01-18T18:30'), '2027-01-19T15:00');
  assert.equal(when('tonight', '2027-01-18T23:44'), '2027-01-18T23:49');
  assert.equal(when('tonight', '2027-01-18T23:50'), '2027-01-18T23:55');
  const later = usualParts();
  later.times.tonight = '21:00';
  assert.equal(when('tonight', '2027-01-18T20:30', later), '2027-01-18T21:00');
  assert.equal(when('tonight', '2027-01-18T23:50', later), '2027-01-19T00:44', 'its window moved with it');
});

test('reminders.dayparts: a day alone takes the hour of its space, else that of the morning', () => {
  const parts = { ...usualParts(), dayAlone: { work: '09:30' } };
  const on = (space: string): unknown =>
    flat(grammar.read('remind me on Friday to call Ana', at(set.now), set.zone, parts, space))['at'];
  assert.deepEqual([on('work'), on('personal')], ['2027-01-22T09:30', '2027-01-22T08:00']);
});
