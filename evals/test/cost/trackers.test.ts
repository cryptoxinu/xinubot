import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from '../../../daemon/test/support/loop-lab.ts';
import type { MailDaemon } from '../../../daemon/test/support/mail-daemon.ts';
import { until } from '../../../daemon/test/support/model-lab.ts';
import { BOT, isAboutItem, pipelineDaemon } from '../../../daemon/test/support/pipeline-daemon.ts';
import { BOT as TRAVEL, booking, tripsDaemon } from '../../../daemon/test/support/trips-daemon.ts';
import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import prices from '../../prices/normal-day.json' with { type: 'json' };
import { sayMetric } from '../../src/say.ts';

// What the trackers add to a normal day (06-verification.md, 4.13): eight mails for the pipeline, two mails of a booking, and
// one run that begins because a row has changed. On what ships, with every request that it makes, at the prices of the list.

const MAILS = 8;
/** Half of the share of all automations. */
const MOST = 0.03;
/** A mail of about 1,500 tokens. */
const LONG =
  'The market of small workshops grows by a little each year, and most of them still plan on paper. '
    .repeat(60)
    .trimEnd();

interface Used {
  dollars: number;
  requests: number;
  runs: number;
}
function usedIn({ d }: Pick<MailDaemon, 'd'>): Used {
  const { input, cachedRead, cacheWrite, output } = prices.classes.background;
  const rows = d.rows('SELECT run_id, bot, input, cached_read, cache_write, output FROM usage');
  // The primary bot can notice the same mail independently. Charge every request, count only tracker runs.
  const tracker = rows.filter((u) => u['bot'] === BOT || u['bot'] === TRAVEL);
  const each = rows.map(
    (u) =>
      Number(u['input']) * input +
      Number(u['cached_read']) * cachedRead +
      Number(u['cache_write']) * cacheWrite +
      Number(u['output']) * output,
  );
  return {
    dollars: each.reduce((a, b) => a + b, 0) / 1_000_000,
    requests: rows.length,
    runs: new Set(tracker.map((u) => u['run_id'])).size,
  };
}

test('cost.day_trackers: eight mails for the pipeline, two bookings and a changed row stay within their share of a day', async (t) => {
  const people = Array.from({ length: MAILS }, (_, i) => ({
    ...{ name: `Pat Number${i}`, address: `pat@fund${i}.example`, firm: `Fund ${i}` },
  }));
  const p = await pipelineDaemon(t, { people });
  for (const { name, firm } of people) await p.byHand({ firm, contact: name, stage: 'lead' });
  p.reads = (asked) => ({
    next_step: `send plan ${/send plan (\d)/.exec(asked)?.[1] ?? assert.fail(asked)}`,
  });
  const automation = {
    ...{ name: 'Before a meeting', slug: 'before-a-meeting', model: 'background', tools: [] },
    trigger: {
      ...{ kind: 'tracker', space: 'work', collection: 'pipeline' },
      when: { op: 'updated', field: 'stage', equals: 'meeting' },
    },
    prompt: 'Say what to bring to the firms that are at a meeting now.',
    delivery: { space: 'work', notify: 'log' },
    budget: { perRunMicro: 50_000, perDayMicro: 250_000 },
    ...{ missed: 'run_once', priority: 'normal', provenance: 'user' },
  } as JsonObject;
  const made = await p.d.phone.change('PUT', `/automations/${BOT}/before-a-meeting`, { automation });
  const items = [made['ref']] as Json;
  const authority = p.d.phone.own({ kind: 'automation', items, purpose: 'enable' });
  await p.d.phone.change('POST', '/automations/enable', { authority: authority as unknown as Json });

  await p.aged();
  const before = usedIn(p);
  for (const [i, { name, address }] of people.entries()) {
    p.mail({ from: `${name} <${address}>`, subject: 'Our talks', text: `Please send plan ${i}. ${LONG}` });
    await p.looked();
  }
  assert.deepEqual(
    (await p.rowsOf()).map((r) => r.data['next_step']).sort(),
    people.map((_, i) => `send plan ${i}`),
    p.d.lines.slice(-8).join(''),
  );
  const mails = usedIn(p);
  assert.equal(mails.runs - before.runs, MAILS, 'each mail is a run of its own');
  assert.equal(p.d.script.seen.filter(isAboutItem).length, MAILS, 'and is read once');

  await p.byHand({ stage: 'meeting' }, await p.row('Pat Number3'));
  await until('the changed row has started its run', () => usedIn(p).runs === mails.runs + 1, 60_000);
  await p.quiet();
  assert.match(textOf(p.d.script.seen.at(-1) ?? assert.fail('nothing was asked')), /Fund 3/);
  const pipeline = usedIn(p);

  const x = await tripsDaemon(t);
  const start = usedIn(x);
  for (const [i, reference] of ['QX7K2M', 'ZR4T9P'].entries()) {
    const flight = booking(
      {
        ...{ kind: 'flight', provider: 'Blue Air', reference, service: `BA 21${i}` },
        ...{ start: x.on(5 + 20 * i, '09:30'), end: x.on(5 + 20 * i, '10:30') },
        ...{ startPlace: 'Lisbon (LIS)', endPlace: 'Porto (OPO)' },
      },
      'booking@mail.blueair.example',
    );
    x.comes({ ...flight, text: `${flight.text} ${LONG}` });
    await x.looked();
  }
  assert.equal((await x.rowsOf()).length, 2, x.d.lines.slice(-8).join(''));
  const trips = usedIn(x);
  assert.equal(trips.runs - start.runs, 2);

  const cost = pipeline.dollars - before.dollars + trips.dollars - start.dollars;
  const requests = pipeline.requests - before.requests + trips.requests - start.requests;
  console.log(`the trackers of a normal day: $${cost.toFixed(4)} in ${requests} requests`);
  sayMetric(t, 'cost.day.trackers', cost, MAILS + 3);
  assert.ok(cost > 0 && cost <= MOST, String(cost));
});
