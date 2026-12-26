import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Entry, dayFrom, dayNumber } from '../../src/capture/series.ts';
import { lineOf, weeklyLines } from '../../src/capture/trends.ts';
import type { Collection } from '../../src/trackers/types.ts';
import { readSchema } from '../../src/trackers/schema.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
/** A Sunday. */
const TO = dayNumber('2027-01-31');
const WEEK = { from: TO - 7, to: TO };

const tracker = (yaml: string): Collection => ({ space: 'work', slug: 'runs', schema: readSchema(yaml) });
const runs = tracker(RUNS);
const withUnit = (unit: string): Collection => tracker(RUNS.replace('unit: km', `unit: ${unit}`));
/** Entries by how many days before the Sunday they are. */
const entries = (...of: (readonly [ago: number, distance: number])[]): Entry[] =>
  of.map(([ago, distance]) => ({ day: TO - ago, at: 0, data: { distance } as JsonObject }));
/** Four weeks of two entries each, and one that is older. */
const usual = (n: number): (readonly [number, number])[] =>
  [36, 34, 32, 27, 25, 20, 18, 13, 11].map((ago) => [ago, n] as const);

test('capture.trends: a week is one line when it holds a best, the end of a run of days or a change of a fifth', () => {
  const line = (c: Collection, ...of: (readonly [number, number])[]): string | null =>
    lineOf(c, entries(...of), WEEK);
  assert.equal(line(runs, ...usual(5), [3, 5], [1, 5]), null, 'a week like the others is not worth a word');
  assert.equal(line(runs, ...usual(5), [3, 5], [1, 12.5]), 'The most so far: 12.5 km on Saturday.');
  assert.equal(line(runs, ...usual(5), [3, 12.5], [0, 20]), 'The most so far: 12.5 km on Thursday.');
  assert.equal(line(runs, ...usual(5), [3, 5]), '5 km, 50% less than in the four weeks before.');
  assert.equal(
    line(runs, ...usual(5), [5, 4], [3, 4], [1, 4]),
    '12 km, 20% more than in the four weeks before.',
  );
  assert.equal(line(runs, ...usual(5), [5, 4], [3, 4], [1, 3]), null, 'under a fifth');
  assert.equal(line(runs, ...usual(5)), 'Nothing this week, after 10 km a week in the four weeks before.');
  assert.equal(line(runs, ...usual(5).slice(3), [3, 9]), null, 'seven rows are too few');

  const daily = [9, 8, 7, 6, 5].map((ago) => [ago, 5] as const);
  assert.equal(line(runs, ...usual(5).slice(0, 3), ...daily), '5 days in a row, up to Tuesday.');
  const goesOn = [5, 4, 3, 2, 1].map((ago) => [ago, 1] as const);
  assert.equal(line(runs, ...usual(5).slice(1, 4), ...goesOn), null, 'this run still goes on');
  const ofBefore = [15, 14, 13, 12, 11].map((ago) => [ago, 5] as const);
  assert.equal(line(runs, ...usual(5).slice(1, 4), ...ofBefore), null, 'this one ended in a week before');
});

test('capture.trends: a weight is never added up and has no best, and without a unit the entries are counted', () => {
  const weight = (n: number) => [...usual(80), [3, n] as const, [1, n] as const];
  assert.equal(lineOf(withUnit('kg'), entries(...weight(84)), WEEK), null);
  assert.equal(
    lineOf(withUnit('kg'), entries(...weight(60)), WEEK),
    '60 kg on average, 25% less than in the four weeks before.',
  );
  const plain = tracker(RUNS.replace(', unit: km', ''));
  assert.equal(
    lineOf(plain, entries(...usual(5), [5, 50], [3, 50], [1, 50]), WEEK),
    '3 entries, 50% more than in the four weeks before.',
  );
  assert.equal(
    lineOf(plain, entries(...usual(5), [3, 5]), WEEK),
    '1 entry, 50% fewer than in the four weeks before.',
  );
  assert.equal(lineOf(withUnit('mmHg'), entries(...usual(120), [3, 140]), WEEK), null, 'nobody counts these');
});

test('capture.trends: the lines are there on a Sunday only, for no tracker that is put away, and they notify nobody', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  const weekday = (): number => dayFrom(dayNumber(today(x))).dayOfWeek;
  const lines = (space = 'work') => x.store.readTx((r) => weeklyLines(r, space, x.clock.now()));
  while (weekday() !== 1) await x.away(DAY);
  for (let week = 0; week < 6; week++)
    for (const [text, days] of [
      ['ran 5k', 3],
      [week === 5 ? 'ran 8k' : 'ran 5k', 2],
    ] as const) {
      assert.equal(await x.hears(thread, text), 0);
      await x.away(days * DAY);
      if (days === 2 && week < 5) await x.away(2 * DAY);
    }
  assert.equal(weekday(), 6);
  assert.deepEqual(lines(), []);
  await x.away(DAY);
  const cards = x.count('SELECT count(*) AS n FROM cards');
  assert.deepEqual(lines(), [
    {
      ...{ id: 'week:runs', title: 'Runs', summary: 'The most so far: 8 km on Thursday.' },
      ...{ source: { kind: 'tracker', ref: 'work/runs' }, asksOwner: false, actions: ['dismiss'] },
    },
  ]);
  assert.equal(x.count('SELECT count(*) AS n FROM cards'), cards);
  assert.deepEqual(x.openCards('question'), []);
  assert.deepEqual(lines('personal'), []);
  await x.hears(thread, 'stop tracking runs');
  assert.deepEqual(lines(), []);
});
