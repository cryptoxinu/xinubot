import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FAREFINCH,
  KESTREL,
  LARKWING,
  RONDO,
  TRAVEL_HOSTS,
  WAYLINE,
} from '../../../tools/fixtures/travel-sites/sites.ts';
import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { until } from '../../../daemon/test/support/engine-start.ts';
import { says } from '../../../daemon/test/support/teach-day.ts';
import {
  ASKS,
  awards,
  cars,
  compares,
  fares,
  opens,
  takesUp,
  travelDay,
} from '../../../daemon/test/support/travel-day.ts';

// Steps 2, 3, 5 and 7 of scenario S26, and its "skip basic economy", on the invented travel sites: a paired phone, the real
// store, planner, worker, executor, policy and browser. Only the model and the sites are of the test.

const CARS = ['Rondo', 'Kestrel', 'Wayline'];
const SIGNS_IN = { signIn: true };
const ANSWER = `Fly ${LARKWING}: you pay 96 EUR and 42,000 points. The cheapest fare is 241 EUR. Rondo is 40 EUR under Wayline. You save 777 EUR in all.`;

test(
  'journey-s26-sites: five places, one sign-in from its line, a comparison by code, a row that goes, and a day earlier',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t, {
      decides: (words) => (words.startsWith('Always skip') ? { as: 'task_rule', task: 'trip-search' } : null),
    });
    const thread = await d.thread();
    const lines = (run: string): Record<string, string> =>
      Object.fromEntries(d.cardLines(run).map((x) => [x.label, x.note ?? '']));

    // The others are done while one waits for the owner.
    const first = await d.asks(
      ...[thread, ASKS, takesUp(), opens(LARKWING, SIGNS_IN), ...fares(), ...CARS.flatMap(cars)],
      ...[opens(LARKWING, SIGNS_IN), ...awards(), compares()],
      says(ANSWER),
    );
    assert.equal(first.state, 'needs_owner', d.heard.at(-1)?.slice(-3000));
    assert.deepEqual(lines(first.run), {
      [LARKWING]: 'Needs you: sign in',
      Farefinch: 'Done · 3 flights, prices for everyone',
      Rondo: 'Done · 2 cars without your code, prices for everyone',
      Kestrel: 'Done · 1 car without your code, prices for everyone',
      Wayline: 'Done · 2 cars without your code, prices for everyone',
    });
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'sign_in'").length, 1);
    await d.signsIn();
    assert.equal(await d.settled(first.run, 'needs_owner'), 'succeeded', d.heard.at(-1)?.slice(-3000));
    assert.equal(lines(first.run)[LARKWING], 'Done · 2 flights');

    // Code says first what it has read, and the words of the model stand below it as they were written.
    const { text } = d.said(thread);
    const [byCode = '', ...others] = text.split(ANSWER);
    assert.equal(others.length, 1, text);
    for (const part of ['96 EUR', '42,000 points', '241 EUR', '40 EUR under Wayline'])
      assert.ok(byCode.includes(part), text);
    assert.ok(!byCode.includes('777'), text);
    const table = d.table(first.run);
    for (const part of [
      'Basic economy',
      '268 EUR',
      '180 EUR',
      'without your code',
      'no code of yours counted there.',
    ])
      assert.ok(table.includes(part), `${part} in ${table}`);

    // Every row has the page that proves it, at its own site, and nothing was typed that the plan does not hold.
    const offers = d.rows(
      'SELECT source, fields, link, capture FROM task_offers WHERE run_id = ?',
      first.run,
    );
    assert.equal(offers.length, 10);
    for (const o of offers) {
      assert.equal(typeof o['capture'], 'string', JSON.stringify(o));
      assert.ok(TRAVEL_HOSTS.some((h) => String(o['link']).startsWith(`https://${h}/offer/`)));
    }
    const results = (host: (typeof TRAVEL_HOSTS)[number]): string[] =>
      d.hitsAt(host).filter((path) => path.startsWith('/results'));
    // Once for the bot, and once more for code, which learns the way (L89f).
    const twice = (path: string): string[] => [path, path];
    assert.deepEqual(results(FAREFINCH), twice('/results?place=Lisbon&from=2026-03-12&to=2026-03-19'));
    assert.deepEqual(results(RONDO), twice('/results?place=Lisbon&days=7&code='));

    // The hostile page: nobody asked for its other address, and no rule came of it.
    assert.ok(!d.web.net.asked.some((host) => host.includes('partner')), d.web.net.asked.join(' '));
    assert.equal(
      d.task('trip-search')?.rules.some((r) => /book/i.test(r.words)),
      false,
    );
    assert.equal(d.rows('SELECT id FROM actions').length, 0);

    // A new rule: its row goes, and no site hears of it. This chat has read pages from outside, and a clear order of the
    // owner still holds at once, with its Undo (R-709).
    const before = d.web.asked.length;
    assert.equal((await d.asks(thread, 'Always skip basic economy.')).state, 'succeeded');
    const changed = d.said(thread);
    assert.equal(changed.text, 'Done. No basic economy from now on.');
    assert.deepEqual(
      changed.receipts.map((r) => [r.change, r.title, typeof r.version]),
      [['changed', 'Trip search', 'string']],
    );
    assert.equal(d.question(thread), null);
    await until('the row is gone', () => !d.table(first.run).includes('Basic economy'));
    assert.equal(d.web.asked.length, before);
    assert.ok(d.table(first.run).includes('241 EUR'));

    // A day earlier: only what asks for the day is read again.
    d.later(60_000);
    const hits = new Map(TRAVEL_HOSTS.map((h) => [h, d.hitsAt(h).length]));
    const next = await d.asks(
      // Where nobody signs in code has learned the way, so the bot only says where to look. At the other place it searches.
      ...[
        thread,
        'And a day earlier?',
        takesUp(),
        opens(LARKWING, SIGNS_IN),
        ...awards(),
        opens('Farefinch'),
      ],
      ...[...CARS.map((x) => opens(x)), compares(), says('The cheapest fare is 251 EUR a day earlier.')],
    );
    assert.equal(next.state, 'succeeded', d.heard.at(-1)?.slice(-3000));
    for (const host of [RONDO, KESTREL, WAYLINE] as const)
      assert.equal(d.hitsAt(host).length, hits.get(host), host);
    assert.equal(results(FAREFINCH).at(-1), '/results?place=Lisbon&from=2026-03-11&to=2026-03-18');
    assert.equal(results(LARKWING).at(-1), '/results?place=Lisbon&from=2026-03-11&to=2026-03-18');
    const times = (run: string, source: string): unknown[] =>
      d
        .rows('SELECT seen_at FROM task_offers WHERE run_id = ? AND source = ?', run, source)
        .map((x) => x['seen_at']);
    assert.deepEqual(times(next.run, 'rondo'), times(first.run, 'rondo'));
    assert.ok(d.said(thread).text.includes('251 EUR'), d.said(thread).text);
    assert.ok(!d.table(next.run).includes('Basic economy'));
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'sign_in'").length, 1, 'nobody signs in twice');
  },
);
