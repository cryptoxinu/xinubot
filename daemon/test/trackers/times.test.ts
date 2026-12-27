import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { relativePeriod } from '../../src/trackers/times.ts';
import { type TrackerLab, byHand, shippedTracker, trackerLab } from './support/lab.ts';

const collection = 'company-metrics';
const path = `work/${collection}`;
type Row = readonly [metric: string, period: string, value: number, unit: string, asOf: string];
const REVENUE: readonly Row[] = [
  ['revenue', 'November 2026', 3.5, 'EUR m', '2026-11-30'],
  ['revenue', 'December 2026', 3.9, 'EUR m', '2026-12-31'],
];
/** It is 15 January 2027. */
async function lab(t: Parameters<typeof trackerLab>[0], rows: readonly Row[]): Promise<TrackerLab> {
  const x = await trackerLab(t);
  x.put(shippedTracker('work', collection));
  x.clock.set(Date.parse('2027-01-15T12:00:00Z') - x.clock.now());
  for (const [metric, period, value, unit, as_of] of rows)
    await x.edit(byHand({ metric, period, value, unit, as_of, status: 'approved' }), path);
  return x;
}
const open = (x: TrackerLab, text: string): string[] =>
  x
    .port('metricClaims')
    .check('work', text, [])
    .open.map((o) => o.text);
/** Both lists at once, so that a run tells all that is judged wrongly. */
function holds(x: TrackerLab, { right, wrong }: { right: string[]; wrong: string[] }): void {
  const flagged = right.filter((text) => open(x, text).length > 0);
  const passed = wrong.filter((text) => open(x, text).length === 0);
  assert.deepEqual({ flagged, passed }, { flagged: [], passed: [] });
}

test('metrics.times: a time that is not one approved period never lets the newest figure pass', async (t) => {
  const x = await lab(t, REVENUE);
  holds(x, {
    right: [
      'Revenue was €3.9m.',
      'Revenue was €3.9m last month.',
      'Revenue was €3.9m a month ago.',
      'Revenue was €3.5m two months ago.',
      'Two months ago, revenue was €3.5m.',
      'Revenue was €3.5m 2 months ago and €3.9m last month.',
      'Revenue was €3.5m the month before last.',
      'Our monthly revenue is €3.9m.',
      'Our monthly revenue was €3.5m in November.',
      'Revenue in the month of November was €3.5m.',
      "Revenue in Nov '26 was €3.5m.",
      'Revenue was approx. €3.9m in December.',
      'Revenue was €3.9m at the time of writing.',
      'As discussed two weeks ago, our revenue was €3.9m in December.',
      'Revenue was €3.9m in December and we can talk next week.',
      'Revenue was €3.9m in December and we can talk on Monday.',
      'Our annual report says that revenue was €3.9m in December.',
      'Good news about our three-year plan: revenue was €3.9m in December.',
      'It was a pleasure to meet you last week. Revenue was €3.9m in December.',
      'Revenue im letzten Monat: 3,9 Mio. EUR.',
      'Revenue im vergangenen Monat: 3,9 Mio. Euro.',
      'Die Revenue lag im letzten Monat bei 3,9 Mio. €.',
      'Die Revenue lag vor zwei Monaten bei 3,5 Mio. EUR.',
      'Vor einem Monat lag die Revenue bei 3,9 Mio. EUR.',
      'Im vorletzten Monat lag die Revenue bei 3,5 Mio. EUR.',
      'Die monatliche Revenue liegt bei 3,9 Mio. EUR.',
      'Wie vor zwei Wochen besprochen, lag die Revenue im Dezember bei 3,9 Mio. EUR.',
      'Im Dezember lag die Revenue bei ca. 3,9 Mio. EUR und wir sprechen nächste Woche.',
    ],
    wrong: [
      'Revenue was €3.9m two months ago.',
      'Two months ago, revenue was €3.9m.',
      'Two months ago revenue was approx. €3.9m.',
      'Revenue was €3.9m a year ago.',
      'Revenue was €3.9m about a month ago.',
      'Revenue was €3.9m a few months ago.',
      'Revenue was €3.9m one and a half months ago.',
      'Revenue was €3.9m the month before last.',
      'Revenue was €3.9m over the last two quarters.',
      'Revenue was €3.9m in the past 6 months.',
      'Revenue was €3.9m for the trailing twelve months.',
      'Revenue was €3.9m over the last month.',
      'Revenue was €3.9m in recent months.',
      'Revenue was €3.9m in the first nine months of the year.',
      'Revenue was €3.9m in 18 months.',
      'Revenue was €3.9m last fiscal year.',
      'Revenue was €3.9m in FY26.',
      'Revenue was €3.9m in fiscal 2026.',
      'Revenue was €3.9m in 2025/26.',
      'Revenue was €3.9m year to date.',
      'Revenue was €3.9m YTD.',
      'Revenue was €3.9m so far this year.',
      'Revenue to date is €3.9m.',
      'Our annual revenue is €3.9m.',
      'Revenue is €3.9m per year.',
      'Revenue is €3.9m a week.',
      'Annualised revenue is €3.9m.',
      'Our quarterly revenue is €3.9m.',
      'Revenue for the quarter was €3.9m.',
      'Revenue for the full year was €3.9m.',
      'Revenue for the year ended 31 December 2026 was €3.9m.',
      'Revenue since December is €3.9m.',
      'Revenue through December was €3.9m.',
      'Revenue in early December was €3.9m.',
      'Revenue was €3.9m in mid-December.',
      "Revenue was €3.9m in Dec '25.",
      "Revenue was €3.9m in Q4'25.",
      'First quarter revenue was €3.9m.',
      'Revenue was €3.9m in the same month last year.',
      'Revenue was €3.9m back then.',
      'Revenue was €3.9m last summer.',
      'Revenue was €3.9m two weeks ago.',
      'November was good, and in the previous month revenue was €3.9m.',
      'Our revenue a year ago:\n€3.9m',
      'Die Revenue lag vor zwei Monaten bei 3,9 Mio. EUR.',
      'Vor einem Jahr lag die Revenue bei 3,9 Mio. EUR.',
      'Vor einem halben Jahr lag die Revenue bei 3,9 Mio. EUR.',
      'Im vorletzten Monat lag die Revenue bei 3,9 Mio. EUR.',
      'In den letzten zwei Quartalen lag die Revenue bei 3,9 Mio. EUR.',
      'Im letzten Geschäftsjahr lag die Revenue bei 3,9 Mio. EUR.',
      'Seit Jahresbeginn lag die Revenue bei 3,9 Mio. EUR.',
      'Die Revenue liegt bisher bei 3,9 Mio. EUR.',
      'Die jährliche Revenue liegt bei 3,9 Mio. EUR.',
      'Die Revenue liegt bei 3,9 Mio. EUR pro Jahr.',
      'Im Vorjahr lag die Revenue bei 3,9 Mio. EUR.',
      'Im ersten Halbjahr lag die Revenue bei 3,9 Mio. EUR.',
      'Seit Dezember lag die Revenue bei 3,9 Mio. EUR.',
      'Damals lag die Revenue bei 3,9 Mio. EUR.',
      'Revenue im letzten Monat: 3,5 Mio. EUR.',
    ],
  });
});

test('metrics.times: a figure of a year or a quarter is right under the words that mean one', async (t) => {
  const x = await lab(t, [
    ...REVENUE,
    ['revenue', '2026', 41, 'EUR m', '2026-12-31'],
    ['revenue', 'Q3 2026', 10, 'EUR m', '2026-09-30'],
    ['revenue', 'Q4 2026', 11, 'EUR m', '2026-12-31'],
    ['monthly active users', 'December 2026', 1200, 'users', '2026-12-31'],
    ['runway', 'December 2026', 18, 'months', '2026-12-31'],
  ]);
  holds(x, {
    right: [
      'Our annual revenue is €41m.',
      'Our annual revenue was €41m in 2026.',
      'Revenue last year was €41m.',
      'Revenue for the year 2026 was €41m.',
      'Revenue for the year ended 31 December 2026 was €41m.',
      'Revenue in FY26 was €41m.',
      'Unsere jährliche Revenue liegt bei 41 Mio. EUR.',
      'Im Jahr 2026 lag die Revenue bei 41 Mio. EUR.',
      'Our quarterly revenue is €11m.',
      'Revenue was €10m two quarters ago.',
      'Revenue was €10m the quarter before last.',
      'Vor zwei Quartalen lag die Revenue bei 10 Mio. EUR.',
      // A name and a unit are no time.
      'We have 1,200 monthly active users in December 2026.',
      'Our runway is 18 months.',
      'Our runway was 18 months in December.',
    ],
    wrong: [
      'Our annual revenue is €11m.',
      'Our quarterly revenue is €41m.',
      'Revenue was €11m two quarters ago.',
      'Revenue was €41m two years ago.',
      'Revenue was €41m over the last two quarters.',
      'Our runway is 24 months.',
      'Our runway was 18 months a year ago.',
    ],
  });
});

test('metrics.times: a period asked for in words is one whole period, or no period', () => {
  const at = (said: string): (number | undefined)[] | null => {
    const time = relativePeriod(said, '2027-01-15');
    return time === null ? null : [time.year, time.n];
  };
  assert.deepEqual(
    ['last month', 'two months ago', 'vorletzter Monat', 'vor zwei Quartalen', 'last year'].map(at),
    [
      [2026, 12],
      [2026, 11],
      [2026, 11],
      [2026, 3],
      [2026, undefined],
    ],
  );
  for (const said of [
    'year to date',
    'last two quarters',
    'November 2026',
    'last month so far',
    'a year ago',
  ])
    assert.equal(at(said), null, said);
});

test('metrics.times: a question for two months ago finds that month', async (t) => {
  const x = await lab(t, REVENUE);
  const thread = x.chat();
  await x.tell(thread, 'What did we earn?');
  const where = [
    { field: 'metric', op: 'eq', value: 'revenue' },
    { field: 'period', op: 'eq', value: 'two months ago' },
  ] satisfies JsonObject[];
  const { value } = await x.use(thread, 'query', { collection, where });
  assert.deepEqual(
    value.records?.map((r) => r.data['value']),
    [3.5],
  );
});
