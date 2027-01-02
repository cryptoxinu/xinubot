import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject, RecordHistoryAnswer, TrackerPage, TrackersAnswer } from '@xinu/proto';
import { Refused } from '../support/scripted-client.ts';
import { type TrackerDay, trackerDay } from './support/day.ts';
import { PIPELINE, shippedTracker } from './support/lab.ts';

// What the table and the trips of the apps stand on (L25, rules 29 to 32), as a paired phone gets it over HTTP.

const TABLE = '/trackers/personal/pipeline';
const TRIPS = '/trackers/personal/trips';

const pageOf = async (d: TrackerDay, path: string): Promise<TrackerPage> =>
  (await d.phone.call('GET', path)) as unknown as TrackerPage;
const historyOf = async (d: TrackerDay, id: string): Promise<RecordHistoryAnswer> =>
  (await d.phone.call('GET', `/records/${id}/history`)) as unknown as RecordHistoryAnswer;
const add = async (d: TrackerDay, path: string, values: JsonObject): Promise<string> => {
  const { id } = await d.phone.change('POST', `${path}/records`, { op: { type: 'upsert', values } });
  return typeof id === 'string' ? id : assert.fail('nothing was written');
};
const edit = (d: TrackerDay, recordId: string, rev: number, values: JsonObject): Promise<JsonObject> =>
  d.phone.change('POST', `${TABLE}/records`, { op: { type: 'upsert', recordId, rev, values } });
/** What the daemon says to a change that it does not make. */
const refusal = async (change: Promise<JsonObject>): Promise<JsonObject> => {
  try {
    await change;
  } catch (e) {
    if (e instanceof Refused) return e.answer.body;
    throw e;
  }
  return assert.fail('it was taken');
};

test('daemon.table: a stale edit changes nothing and brings the other value, and a view names its columns and rows', async (t) => {
  const d = await trackerDay(t, []);
  d.tracker('pipeline');
  const late = { firm: 'Alder Partners', stage: 'lead', next_step_due: '2026-03-04' };
  const alder = await add(d, TABLE, { ...late, amount: { minor: 25_000_000, currency: 'EUR' } });
  await add(d, TABLE, { firm: 'Lantern Fund', stage: 'contacted' });

  // Another device was faster. The phone still shows revision 1.
  assert.deepEqual(await edit(d, alder, 1, { stage: 'meeting' }), { id: alder, rev: 2, change: 'changed' });
  const [before, past] = [await pageOf(d, TABLE), await historyOf(d, alder)];
  const said = await refusal(edit(d, alder, 1, { stage: 'passed' }));
  assert.equal(said['code'], 'conflict');
  const details = said['details'] as JsonObject;
  assert.deepEqual(
    { ...details, data: (details['data'] as JsonObject)['stage'] },
    { reason: 'changed_since', id: alder, rev: 2, data: 'meeting', origin: 'owner', removed: false },
  );
  assert.deepEqual(await pageOf(d, TABLE), before);
  assert.deepEqual(await historyOf(d, alder), past);

  // The owner has seen both and takes their own. Undo brings the other one back.
  assert.deepEqual(await edit(d, alder, 2, { stage: 'passed' }), { id: alder, rev: 3, change: 'changed' });
  await d.phone.change('POST', `/records/${alder}/undo`, { rev: 3 });
  const { rows, fields, views } = await pageOf(d, TABLE);
  assert.deepEqual(
    rows.map((r) => [r.data['firm'], r.data['stage'], r.rev, r.origin]),
    [
      ['Alder Partners', 'meeting', 4, 'owner'],
      ['Lantern Fund', 'contacted', 1, 'owner'],
    ],
  );
  assert.deepEqual(fields.find((f) => f.name === 'stage')?.options, [
    ...['lead', 'contacted', 'meeting', 'diligence', 'committed', 'passed'],
  ]);
  assert.deepEqual(views, ['overdue']);
  const view = await pageOf(d, `${TABLE}?view=overdue`);
  assert.deepEqual([view.columns, view.rows.map((r) => r.id)], [['firm', 'next_step_due'], [alder]]);
});

test('daemon.table: the amounts of each currency stand together, in both directions', async (t) => {
  const d = await trackerDay(t, []);
  const by = (name: string, dir: string): string =>
    `  - { name: ${name}, columns: [firm], sort: [{ field: amount, dir: ${dir} }] }\n`;
  d.tracker('pipeline', PIPELINE.replace('views:\n', `views:\n${by('up', 'asc')}${by('down', 'desc')}`));
  // By the figure alone 95 USD would stand before 96 EUR, and by its text after 100 EUR.
  const amounts: [string, number, string][] = [
    ['Old Mill', 9500, 'USD'],
    ['Alder Partners', 10_000, 'EUR'],
    ['Lantern Fund', 9600, 'EUR'],
  ];
  for (const [firm, minor, currency] of amounts) await add(d, TABLE, { firm, amount: { minor, currency } });
  await add(d, TABLE, { firm: 'Without one' });
  const firms = async (view: string): Promise<unknown[]> =>
    (await pageOf(d, `${TABLE}?view=${view}`)).rows.map((r) => r.data['firm']);
  assert.deepEqual(await firms('up'), ['Lantern Fund', 'Alder Partners', 'Old Mill', 'Without one']);
  assert.deepEqual(await firms('down'), ['Old Mill', 'Alder Partners', 'Lantern Fund', 'Without one']);
});

test('daemon.trip_zones: a trip over a change of the clocks comes in its true order, each time with its own zone', async (t) => {
  const d = await trackerDay(t, []);
  d.tracker('trips', Object.values(shippedTracker('personal', 'trips'))[0]);
  // New York turns its clocks back on this night: 01:30 is still summer time, and 02:10 is not.
  const at = (hour: string, timeZone: string): Json => ({ local: `2035-11-04T${hour}`, timeZone });
  const [york, london] = ['America/New_York', 'Europe/London'];
  const parts: [string, string, string, string][] = [
    ['late bus', '02:10', '02:40', york],
    ['early train', '05:45', '06:30', london],
    ['night bus', '01:30', '01:50', york],
    ['second train', '06:50', '07:30', london],
  ];
  for (const [service, start, end, zone] of parts)
    await add(d, TRIPS, {
      ...{ trip: 'Two cities', kind: 'other', provider: 'Example Lines', status: 'booked', service },
      ...{ start: at(start, zone), end: at(end, zone) },
    });
  const { rows } = await pageOf(d, `${TRIPS}?view=upcoming`);
  assert.deepEqual(
    rows.map((r) => [r.data['service'], r.data['start']]),
    [
      ['night bus', at('01:30', york)],
      ['early train', at('05:45', london)],
      ['second train', at('06:50', london)],
      ['late bus', at('02:10', york)],
    ],
  );
});

test('daemon.trip_gaps: the page of all trips says what does not fit, with the hours of the desk, and the list names who keeps a tracker', async (t) => {
  const d = await trackerDay(t, []);
  d.tracker('trips', Object.values(shippedTracker('personal', 'trips'))[0]);
  const at = (local: string, timeZone = 'Europe/Lisbon'): Json => ({ local, timeZone });
  const part = (values: JsonObject): Promise<string> => add(d, TRIPS, { status: 'booked', ...values });
  const trip = 'Lisbon';
  await part({
    ...{ trip, kind: 'flight', provider: 'Blue Air', service: 'BA 212' },
    ...{ start: at('2035-05-06T21:30', 'America/New_York'), end: at('2035-05-07T21:15') },
    ...{ start_place: 'New York (JFK)', end_place: 'Lisbon (LIS)' },
  });
  await part({
    ...{ trip, kind: 'hotel', provider: 'Casa Verde', start_place: 'Lisbon' },
    ...{ start: at('2035-05-07T00:00'), end: at('2035-05-10T00:00') },
  });
  await part({
    ...{ trip, kind: 'car', provider: 'Sun Cars', start_place: 'Lisbon Airport', hours: '08:00 - 20:00' },
    ...{ start: at('2035-05-07T11:00'), end: at('2035-05-10T10:00') },
  });
  // A booking that belongs to no trip leaves nothing open.
  await part({ kind: 'hotel', provider: 'Hill House', start: at('2035-07-01T15:00') });
  const problem = 'Blue Air BA 212 lands at 21:15, and the desk of Sun Cars closes at 20:00.';
  const whole = await pageOf(d, TRIPS);
  assert.deepEqual(whole.gaps, [{ trip, gaps: [{ date: '7 May', problem }] }]);
  // A view has only some of the rows, and a later page tells the same again.
  assert.equal((await pageOf(d, `${TRIPS}?view=upcoming`)).gaps, undefined);
  assert.equal((await pageOf(d, `${TRIPS}?after=${whole.rows[0]?.id}`)).gaps, undefined);
  const { trackers } = (await d.phone.call('GET', '/trackers')) as unknown as TrackersAnswer;
  assert.deepEqual(
    trackers.map((x) => [x.slug, x.writers]),
    [['trips', whole.writers]],
  );
});
