import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { registerNewsJob } from '../../src/news/job.ts';
import { emptyRegistries, registeringAs } from '../../src/registry.ts';
import { lastDayAt } from '../../src/scheduler/cron.ts';
import { nextFiring } from '../../src/scheduler/missed.ts';
import { timesOf } from '../../src/scheduler/registries.ts';
import type { FetchPage } from '../../src/tools/web/fetch-tool.ts';
import { automation, every } from '../support/automations.ts';
import { DAY, HOUR, MINUTE, schedulerLab } from '../support/scheduler-lab.ts';

const FEED = 'https://a.example.org/feed';
type Page = Awaited<ReturnType<FetchPage>>;

/** The real scheduler and the real job on one site, at nine in the morning of a Monday in Berlin. */
async function lab(t: TestContext) {
  const site = { titles: ['An old pump'], isDead: false, asked: [] as number[] };
  const s = await schedulerLab(t, {
    wire(h) {
      registerNewsJob({
        store: () => h.store,
        isOffline: () => false,
        fetchPage: () => () => {
          site.asked.push(h.clock.now());
          const items = site.titles.map(
            (x) => `<item><title>${x}</title><link>/${x.replaceAll(' ', '-')}</link></item>`,
          );
          const text = `<rss version="2.0"><channel><title>Site</title>${items.join('')}</channel></rss>`;
          return Promise.resolve(
            (site.isDead
              ? {
                  status: 'error',
                  requestedUrl: FEED,
                  error: { code: 'tool_failed', message: '', retryable: true },
                }
              : { status: 'ok', finalUrl: FEED, text }) as unknown as Page,
          );
        },
      });
    },
  });
  const follow = (slug: string, expr: string, at?: number) =>
    s.make(
      automation({
        ...{ slug, trigger: every(expr) },
        job: {
          runner: 'news',
          params: { subject: slug, reads: [FEED], ...(at === undefined ? {} : { at }) },
        },
      }),
      { given: [{ url: FEED, from: 'owner' }] },
    );
  /** Which followers have told of it. */
  const told = (what: string): string[] =>
    s
      .told('text')
      .filter((x) => x.includes(what))
      .map((x) => /(?:New on|source on) (\w+)/.exec(x)?.[1] ?? '?')
      .toSorted();
  return { s, site, follow, told, until: (hours: number) => s.pass(hours * HOUR, 10 * MINUTE) };
}

test('evening.hour: with looks every four hours the news come at 21, 22 and 23, and so does that a site is dead', async (t) => {
  const { site, follow, told, until } = await lab(t);
  for (const at of [21, 22, 23]) await follow(`s${at}`, '0 */4 * * *', at);
  await follow('morning', '0 8 * * *', 22);
  await until(4.5); // 13:30
  site.titles.unshift('Fresh pump');
  await until(7); // 20:30
  assert.deepEqual(told('Fresh pump'), []);
  await until(1); // 21:30
  assert.deepEqual(told('Fresh pump'), ['s21']);
  await until(1);
  // This one has not looked before, so nothing is new to it.
  assert.deepEqual(told('Fresh pump'), ['s21', 's22']);
  await until(1);
  assert.deepEqual(told('Fresh pump'), ['s21', 's22', 's23']);
  site.titles.unshift('Second pump');
  await until(24);
  assert.deepEqual(told('Second pump'), ['morning', 's21', 's22', 's23']);
  assert.deepEqual(told('Fresh pump'), ['s21', 's22', 's23'], 'each once');

  site.isDead = true;
  await until(4 * 24);
  assert.deepEqual(told('could not be read since'), ['morning', 's21', 's22', 's23']);
});

test('evening.slept: a Mac that slept over the hour tells it once when it wakes, also after midnight', async (t) => {
  const { s, site, follow, told, until } = await lab(t);
  await follow('late', '0 */4 * * *', 22);
  await until(4); // 13:00
  site.titles.unshift('Fresh pump');
  await until(8); // 21:00
  await s.pass(5 * HOUR); // 02:00, in one go
  await until(3);
  assert.deepEqual(told('Fresh pump'), ['late']);
  site.titles.unshift('Second pump');
  await until(16); // 21:00
  assert.deepEqual(told('Second pump'), [], 'the next evening has its own hour');
  await until(2);
  assert.deepEqual([told('Fresh pump'), told('Second pump')], [['late'], ['late']]);
});

test('evening.pairs: no trigger and no hour miss each other, also when the clocks change', () => {
  emptyRegistries();
  const none = (): never => assert.fail('nothing is read here');
  registeringAs('test', () => {
    registerNewsJob({ store: none, isOffline: () => false, fetchPage: () => null });
  });
  const zone = 'Europe/Berlin';
  const triggers = [
    '0 */4 * * *',
    '*/30 * * * *',
    '15 * * * *',
    '0 8 * * *',
    '30 */6 * * *',
    '0 8 * * 1',
    '0 7 * * 1-5',
  ];
  // Over the nights in which an hour is left out and comes twice.
  for (const from of ['2027-03-25T12:00:00Z', '2027-10-28T12:00:00Z'])
    for (const expr of triggers)
      for (let at = 0; at < 24; at++) {
        const start = Date.parse(from);
        const a = { job: { runner: 'news', params: { subject: 'x', reads: [FEED], at } } };
        const trigger = timesOf(a, every(expr));
        const says = `${expr} at ${at} from ${from}`;
        assert.ok(trigger.kind === 'cron');
        let was = lastDayAt(expr, zone, at, start);
        const told: string[] = [];
        // Two hours more, as the clock may have gone back meanwhile.
        const end = start + 9 * DAY + 2 * HOUR;
        let f: ReturnType<typeof nextFiring> = nextFiring(trigger, zone, start);
        while (f !== null && f.at < end) {
          const day: string = lastDayAt(expr, zone, at, f.at, trigger) ?? '';
          if (was === null || day > was) {
            const local = Temporal.Instant.fromEpochMilliseconds(f.at).toZonedDateTimeISO(zone);
            const isLeftOut = at === 2 && day === '2027-03-28';
            assert.equal(local.hour, isLeftOut ? 3 : at, says);
            assert.equal(local.toPlainDate().toString(), day, says);
            told.push(day);
          }
          was = day;
          f = nextFiring(trigger, zone, f.at, f.key);
        }
        assert.equal(new Set(told).size, told.length, says);
        const days = expr.endsWith('* * 1') ? 1 : expr.endsWith('1-5') ? 6 : 9;
        assert.ok(told.length >= days, `${says}: ${told.join(' ')}`);
      }
});
