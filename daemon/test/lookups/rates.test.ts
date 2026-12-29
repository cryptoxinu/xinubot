import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { OpenServices } from '../../src/connections/open-services.ts';
import { XinuError } from '../../src/errors.ts';
import { LookupDesk } from '../../src/lookups/desk.ts';
import { ratesPort, readRates } from '../../src/lookups/rates.ts';
import type { ToolContext } from '../../src/tools/types.ts';
import { Breaker } from '../../src/web/breaker.ts';
import { WebCache } from '../../src/web/cache.ts';
import { ratesAnswer } from '../support/lookup-answers.ts';
import { tempStore } from '../support/temp-store.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

test('rates.read: only a list of one day with a rate for each currency is one', () => {
  const { day, perEuro } = readRates(
    ratesAnswer('2026-12-28', { USD: '1.0677', GBP: '0.83538', JPY: '173.58' }),
  );
  assert.deepEqual(
    [day, perEuro['EUR'], perEuro['USD'], perEuro['GBP'], perEuro['JPY']],
    ['2026-12-28', '1', '1.0677', '0.83538', '173.58'],
  );
  assert.ok(Object.entries(perEuro).every(([k, v]) => /^[A-Z]{3}$/.test(k) && /^[\d.]+$/.test(v)));
  const whole = ratesAnswer('2026-12-28');
  for (const wrong of [
    ...['', '<html>Sign in to the network</html>', '{"rates":{}}', { rates: {} }],
    whole.replace("time='2026-12-28'", "time='yesterday'"),
    whole.replace('</gesmes:Envelope>', "<Cube time='2026-12-27'></Cube></gesmes:Envelope>"),
    whole.replace("rate='1.0800'", "rate='0'"),
    whole.replace("currency='USD'", "currency='GBP'"),
    whole.replaceAll('10.5', 'ten'),
  ])
    assert.throws(() => readRates(wrong), TypeError, JSON.stringify(wrong).slice(0, 80));
});

/** The port on a real desk, with a service that is switched on. `answer` plays the bank. */
function lab(t: TestContext, answer: (now: number) => string) {
  const db = tempStore(t);
  const { store, blobs, clock } = db;
  const runId = db.newId('run');
  const threadId = db.thread();
  store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at) VALUES (?, ?, ?, 'primary', 'work', 'owner', 'ask', 1, 'running', '',
           'native', 0, 0, 0, 1)`,
      )
      .run([runId, runId, threadId]),
  );
  const asked: unknown[] = [];
  const the = { isOn: true };
  const cache = new WebCache({ store: () => store, blobs: () => blobs, clock });
  const breaker = new Breaker({ store: () => store, clock, refused: () => assert.fail('it has no key') });
  const desk = new LookupDesk({
    ...{ clock, cache: () => cache, breaker: () => breaker, isOn: () => the.isOn, gaps: {} },
    sources: () => ({
      ask(row, values) {
        asked.push([row, values]);
        return Promise.resolve().then(() => answer(clock.now()));
      },
    }),
  });
  const services = { state: () => (the.isOn ? 'on' : 'off') } as unknown as OpenServices;
  const port = ratesPort({ store: () => store, services: () => services, desk });
  const ctx = {
    ...{ runId, threadId, space: 'work', attended: true, clock, signal: new AbortController().signal },
  } as unknown as ToolContext;
  const today = () => port.today(ctx, { tool: 'tracker', operation: 'query' });
  const why = async (): Promise<string> => {
    const got = await today();
    return 'why' in got ? got.why : assert.fail(JSON.stringify(got));
  };
  return { clock, asked, the, today, why };
}

test('rates.port: the bank hears nothing, gives its list for three hours, and one of another time is not that of today', async (t) => {
  let back = 1;
  const x = lab(t, (now) => ratesAnswer(dayOf(now - back * DAY)));
  const got = await x.today();
  assert.equal('rates' in got && got.rates.day, dayOf(x.clock.now() - DAY));
  await x.today();
  assert.deepEqual(x.asked, [['rates', {}]]);
  back = 20;
  await x.clock.advance(4 * HOUR);
  assert.match(await x.why(), /newest rates .* not today's rate/);
  assert.equal(x.asked.length, 2);
});

test('rates.port: a silent bank, a page in its place and a switch that is off are one line each', async (t) => {
  for (const answer of [
    () => {
      throw new XinuError('tool_failed', 'no', { status: 500 });
    },
    () => '<html>Welcome to the hotel</html>',
  ])
    assert.match(await lab(t, answer).why(), /does not answer at the moment/);
  const x = lab(t, () => assert.fail('nobody is asked'));
  x.the.isOn = false;
  assert.match(await x.why(), /Daily exchange rate is switched off under Connections/);
});
