import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closest, nextCron, parseCron, perMonth, wallAt } from '../../src/scheduler/cron.ts';

const at = (text: string): number => Temporal.Instant.from(text).epochMilliseconds;
/** What a clock on the wall shows at each firing between two moments, with the difference from UTC. */
function firings(expr: string, zone: string, from: string, to: string): string[] {
  const found: string[] = [];
  let now = at(from);
  for (;;) {
    const due = nextCron(expr, zone, now);
    if (due === null || due.at >= at(to)) return found;
    const shown = Temporal.Instant.fromEpochMilliseconds(due.at).toZonedDateTimeISO(zone);
    found.push(shown.toString({ smallestUnit: 'minute', timeZoneName: 'never' }).slice(5));
    now = due.at;
  }
}

test('cron.dst_table: a fixed time comes once on each day, whatever the clocks do', () => {
  const NY = 'America/New_York';
  const spring = ['2027-03-13T05:00Z', '2027-03-16T04:00Z'] as const;
  assert.deepEqual(firings('30 2 * * *', NY, ...spring), [
    ...['03-13T02:30-05:00', '03-14T03:00-04:00', '03-15T02:30-04:00'],
  ]);
  assert.deepEqual(
    firings('0,30 2-3 14 3 *', NY, ...spring),
    ['03-14T03:00-04:00', '03-14T03:30-04:00'],
    'times that one gap swallows are one firing',
  );
  const autumn = ['2027-11-06T04:00Z', '2027-11-09T05:00Z'] as const;
  assert.deepEqual(firings('30 1 * * *', NY, ...autumn), [
    ...['11-06T01:30-04:00', '11-07T01:30-04:00', '11-08T01:30-05:00'],
  ]);

  const BERLIN = 'Europe/Berlin';
  assert.deepEqual(firings('15 2 * * *', BERLIN, '2027-03-27T12:00Z', '2027-03-29T12:00Z'), [
    ...['03-28T03:00+02:00', '03-29T02:15+02:00'],
  ]);
  assert.deepEqual(firings('15 2 * * *', BERLIN, '2027-10-30T12:00Z', '2027-11-01T12:00Z'), [
    ...['10-31T02:15+02:00', '11-01T02:15+01:00'],
  ]);

  const HOWE = 'Australia/Lord_Howe';
  assert.deepEqual(firings('10 2 * * *', HOWE, '2027-10-02T00:00Z', '2027-10-03T20:00Z'), [
    ...['10-03T02:30+11:00', '10-04T02:10+11:00'],
  ]);
  assert.deepEqual(firings('45 1 * * *', HOWE, '2027-04-02T20:00Z', '2027-04-04T20:00Z'), [
    ...['04-04T01:45+11:00', '04-05T01:45+10:30'],
  ]);
});

test('cron.dst_table: an hourly one fires on every real hour', () => {
  const NY = 'America/New_York';
  assert.deepEqual(firings('30 * * * *', NY, '2027-03-14T05:00Z', '2027-03-14T09:00Z'), [
    ...['03-14T00:30-05:00', '03-14T01:30-05:00', '03-14T03:30-04:00', '03-14T04:30-04:00'],
  ]);
  assert.deepEqual(firings('0 * * * *', NY, '2027-11-07T04:30Z', '2027-11-07T07:30Z'), [
    ...['11-07T01:00-04:00', '11-07T01:00-05:00', '11-07T02:00-05:00'],
  ]);
  assert.equal(firings('*/15 * * * *', NY, '2027-11-07T03:59Z', '2027-11-08T05:00Z').length, 25 * 4);
  assert.equal(firings('*/15 * * * *', NY, '2027-03-14T04:59Z', '2027-03-15T04:00Z').length, 23 * 4);
  // Half an hour that comes again is no other hour.
  const HOWE = 'Australia/Lord_Howe';
  assert.deepEqual(firings('45 * * * *', HOWE, '2027-04-03T14:00Z', '2027-04-03T16:20Z'), [
    ...['04-04T01:45+11:00', '04-04T02:45+10:30'],
  ]);
  assert.deepEqual(firings('0 * * * *', HOWE, '2027-10-02T14:10Z', '2027-10-02T16:10Z'), [
    ...['10-03T01:00+10:30', '10-03T02:30+11:00', '10-03T03:00+11:00'],
  ]);
});

test('cron.dst_table: each step fires once', () => {
  assert.deepEqual(firings('0 */2 * * *', 'Europe/Berlin', '2027-10-30T22:30Z', '2027-10-31T05:30Z'), [
    ...['10-31T02:00+02:00', '10-31T04:00+01:00', '10-31T06:00+01:00'],
  ]);
  assert.deepEqual(firings('0 */2 * * *', 'America/New_York', '2027-03-14T05:30Z', '2027-03-14T09:00Z'), [
    ...['03-14T03:00-04:00', '03-14T04:00-04:00'],
  ]);
});

test('cron: days, names, and the last day of a month', () => {
  const year = ['2027-01-01T00:00Z', '2028-01-01T00:00Z'] as const;
  assert.equal(firings('0 9 30L * *', 'UTC', ...year).length, 12);
  assert.deepEqual(firings('0 9 L 2 *', 'UTC', ...year), ['02-28T09:00+00:00']);
  assert.deepEqual(firings('0 9 * * mon-wed', 'UTC', '2027-01-01T00:00Z', '2027-01-08T00:00Z'), [
    ...['01-04T09:00+00:00', '01-05T09:00+00:00', '01-06T09:00+00:00'],
  ]);
  assert.equal(firings('0 9 1 * 7', 'UTC', '2027-01-01T00:00Z', '2027-02-01T00:00Z').length, 6);
  assert.equal(nextCron('0 9 31 2 *', 'UTC', 0), null);
  assert.notEqual(nextCron('0 9 29 2 *', 'UTC', at('2097-01-01T00:00Z')), null);
  for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '5-1 * * * *', '*/0 * * * *', 'a * * * *'])
    assert.throws(() => parseCron(bad), { code: 'invalid_argument' }, bad);
});

test('cron: a day that a zone leaves out, and a midnight that the clocks skip', () => {
  assert.deepEqual(firings('0 9 * * *', 'Pacific/Apia', '2011-12-29T12:00Z', '2011-12-31T12:00Z'), [
    ...['12-29T09:00-10:00', '12-31T00:00+14:00', '12-31T09:00+14:00'],
  ]);
  assert.deepEqual(firings('10 0 * * *', 'America/Santiago', '2027-09-04T12:00Z', '2027-09-06T12:00Z'), [
    ...['09-05T01:00-03:00', '09-06T00:10-03:00'],
  ]);
});

test('cron: how close and how often', () => {
  const [MINUTE, DAY] = [60_000, 86_400_000];
  assert.equal(closest('*/15 * * * *'), 15 * MINUTE);
  assert.equal(closest('0 9 * * *'), DAY);
  assert.equal(closest('0 9,21 * * *'), DAY / 2);
  assert.equal(closest('59 23 * * 1,2'), DAY);
  assert.equal(closest('0,59 0,23 * * *'), MINUTE);
  assert.equal(closest('0 9 29 2 *'), Infinity);
  assert.deepEqual(
    ['0 9 * * *', '0 9 * * 1', '0 9 1 * *', '0 9 1 1 *', '*/15 * * * *'].map((x) => perMonth(x)),
    [31, 5, 1, 1, 2922],
  );
});

test('cron: a time on the clock, wherever the owner is', () => {
  assert.equal(wallAt('2027-01-05T09:00', 'America/New_York'), at('2027-01-05T14:00Z'));
  assert.equal(wallAt('2027-01-05T09:00', 'Asia/Tokyo'), at('2027-01-05T00:00Z'));
  assert.equal(wallAt('2027-03-14T02:30', 'America/New_York'), at('2027-03-14T07:00Z'));
});
