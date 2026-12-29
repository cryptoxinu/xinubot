import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HealthKind } from '@xinu/proto';
import { ownerZone } from '../../src/engine/zone.ts';
import type { ReadDay } from '../../src/health-days/days.ts';
import { saidOf } from '../../src/health-days/said.ts';
import type { Seen } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  HOME,
  atHome,
  botSaid,
  isAfterTool,
  lastWords,
  plus,
  READS,
  says,
  sendDays,
  shown,
  switchOn,
} from './support/lab.ts';

const zone = 'Europe/Vienna';
const at = (day: string, plainTime: string, timeZone = zone): number =>
  Temporal.PlainDate.from(day).toZonedDateTime({ timeZone, plainTime }).epochMilliseconds;
const row = (day: string, value: number, readAt: number, kind: HealthKind = 'steps'): ReadDay => ({
  ...{ kind, day, value, readAt },
});
const LATER = at('2027-03-31', '12:00');

test('health.as_of: a day that was read before its end is told with the hour, and is in no average', () => {
  const today = '2027-03-30';
  const said = (days: ReadDay[], kind: HealthKind = 'steps'): string => saidOf(kind, days, { today, zone });
  const whole = [row('2027-03-26', 4_000, LATER), row('2027-03-27', 6_000, LATER)];
  const morning = row('2027-03-29', 312, at('2027-03-29', '09:10'));
  assert.equal(
    said([...whole, morning]),
    'Steps: 312 yesterday, as of 09:10. The average of 2 of the 7 days before is 5,000.',
  );
  // A morning in the middle pulls no average down.
  assert.equal(
    said([
      ...whole,
      { ...morning, day: '2027-03-28', readAt: at('2027-03-28', '09:10') },
      row('2027-03-29', 7_000, LATER),
    ]),
    'Steps: 7,000 yesterday. The average of 2 of the 7 days before is 5,000.',
  );
  assert.equal(
    said([row(today, 312, at(today, '09:10'))]),
    'Steps: 312 today so far, as of 09:10.',
    'and today is not over',
  );
  // On the 28th the clocks went forward: the day ends an hour earlier than 24 hours after its beginning.
  const end = at('2027-03-29', '00:00');
  assert.equal(said([row('2027-03-28', 9, end)]), 'Steps: 9 on March 28.');
  assert.equal(said([row('2027-03-28', 9, end - 1)]), 'Steps: 9 on March 28, as of 23:59.');
});

test('health.as_of_night: the night of a day is over at six in the evening', () => {
  const said = (clock: string): string =>
    saidOf('sleep', [row('2027-03-30', 417, at('2027-03-30', clock), 'sleep')], {
      today: '2027-03-30',
      zone,
    });
  assert.equal(said('09:10'), 'Sleep: 6 h 57 min last night, as of 09:10.');
  assert.equal(said('18:00'), 'Sleep: 6 h 57 min last night.');
});

test('health.morning: what the phone read in the morning is next day no whole day, neither on the page nor for a bot', async (t) => {
  const asks = (s: Seen) => (!isAfterTool(s) && lastWords(s).includes('steps') ? READS : says('All right.'));
  const d = await wholeDaemon(t, asks, { signIns: [HOME] });
  await atHome(t, d);
  await switchOn(d);
  const { to: today } = await shown(d);
  const [day, before] = [plus(today, -1), plus(today, -2)];
  const readAt = at(day, '09:10', d.store.readTx(ownerZone));
  await sendDays(
    d,
    [
      { kind: 'steps', day, value: 312 },
      { kind: 'steps', day: before, value: 5_000 },
    ],
    { readAt },
  );
  const now = await shown(d);
  assert.equal(
    now.said[0]?.text,
    'Steps: 312 yesterday, as of 09:10. The average of 1 of the 7 days before is 5,000.',
  );
  assert.deepEqual(now.days.at(-1), { kind: 'steps', day, value: 312 });

  // The model of the owner's own is given the hour with the number.
  const thread = await d.thread();
  await d.ask(thread, 'How many steps did I walk?');
  const given = JSON.stringify(d.script.seen.at(-1)?.blocks).replaceAll('\\', '');
  assert.ok(given.includes(`{"day":"${day}","value":312,"asOf":"09:10"}`), given.slice(-600));
  assert.ok(given.includes(`{"day":"${before}","value":5000}`));
  assert.equal(botSaid(d, thread).length, 1);
});
