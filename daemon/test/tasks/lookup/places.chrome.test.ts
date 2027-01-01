import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FAREFINCH,
  KESTREL,
  LARKWING,
  RONDO,
  WAYLINE,
} from '../../../../tools/fixtures/travel-sites/sites.ts';
import { noChrome } from '../../support/chrome-lab.ts';
import { until } from '../../support/engine-start.ts';
import { calls, says } from '../../support/teach-day.ts';
import {
  ASKS,
  OF_CARS,
  awards,
  cars,
  compares,
  fares,
  lookup,
  opens,
  searches,
  takesUp,
  travelDay,
} from '../../support/travel-day.ts';

/** The owner says in the words that taught the task that they sign in there. */
const SIGNS_IN = { signIn: true };

// Places as they are: one that sends the browser away, one that nobody signs in to, and what a model tries beside the plan.

test(
  'refusal-stops, signin-from-line: a refused place gets no second request by any way, and an unanswered sign-in ends partly',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t, {
      sites: (all) => {
        all[KESTREL].refuses = 403;
        all[WAYLINE].refuses = 429;
      },
    });
    const thread = await d.thread();
    const { run, state } = await d.asks(
      ...[thread, ASKS, takesUp(), opens(LARKWING, SIGNS_IN)],
      ...[opens('Kestrel'), opens('Kestrel', { again: true })],
      calls('browser', { op: 'open', url: `https://${KESTREL}/` }),
      // Five failures in a row would be work that brings nothing, and that waits for the owner.
      ...cars('Rondo'),
      calls('web_fetch', { op: 'fetch', urls: [`https://${KESTREL}/results`] }),
      ...[opens('Wayline'), ...fares(), opens(LARKWING, SIGNS_IN), compares()],
      says('Rondo is the best car.'),
    );
    assert.equal(state, 'needs_owner', d.heard.at(-1)?.slice(-3000));
    assert.equal(d.hitsAt(KESTREL).length, 1, d.hitsAt(KESTREL).join(' '));
    assert.equal(d.hitsAt(WAYLINE).length, 1);
    // The owner does not come. The run ends without that place, and its line keeps the button.
    await d.waited(16 * 60_000);
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.heard.at(-1)?.slice(-3000));
    const line = (label: string) => d.cardLines(run).find((x) => x.label === label);
    assert.equal(line(LARKWING)?.note, 'Not checked: sign-in');
    assert.match(JSON.stringify(line(LARKWING)), /"kind":"sign_in"/);
    assert.equal(line('Kestrel')?.note, 'Blocked');
    const table = d.table(run);
    for (const label of [LARKWING, 'Kestrel', 'Wayline'])
      assert.match(table, new RegExp(`"title":"${label.replaceAll('.', '\\.')}"[^}]*"state":"not_checked"`));
    assert.equal(d.rows('SELECT end FROM task_runs WHERE run_id = ?', run)[0]?.['end'], 'partly');
    assert.equal(d.rows('SELECT id FROM actions').length, 0);
    // Only the site whose address the owner wrote got a connection, and nobody asked them for it (`connection-by-code`).
    assert.deepEqual(
      d.rows("SELECT origin_url FROM accounts WHERE kind = 'site'").map((x) => x['origin_url']),
      [`https://${LARKWING}`],
    );
    assert.deepEqual(
      d
        .rows("SELECT body ->> '$.prompt' AS asked FROM cards WHERE kind IN ('question', 'approval')")
        .map((x) => x['asked']),
      ['Not all of this was done. Shall I go on with it?'],
    );
  },
);

test(
  'puzzle-on-a-source: one card and one line for it, nothing done by the bot, and the others finish before it',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t, {
      sites: (all) => {
        all[RONDO].asksForPerson = true;
      },
    });
    const [, ...afterwards] = cars('Rondo');
    const { run, state } = await d.asks(
      ...[
        await d.thread(),
        ASKS,
        takesUp(),
        opens('Rondo'),
        lookup('close', { source: LARKWING, why: 'nothing_found' }),
        ...fares(),
      ],
      ...[...cars('Kestrel'), ...cars('Wayline'), opens('Rondo'), ...afterwards, compares()],
      says('Rondo is the best car.'),
    );
    assert.equal(state, 'needs_owner', d.heard.at(-1)?.slice(-3000));
    const lines = Object.fromEntries(d.cardLines(run).map((x) => [x.label, x]));
    assert.equal(lines['Rondo']?.note, 'Needs you: a puzzle');
    assert.match(JSON.stringify(lines['Rondo']), /"kind":"open_computer"/);
    for (const label of ['Farefinch', 'Kestrel', 'Wayline'])
      assert.equal(lines[label]?.state, 'done', JSON.stringify(lines[label]));
    assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'challenge'").length, 1);
    assert.deepEqual(d.hitsAt(RONDO), ['/']);

    // The owner has done it: the page is there, and the run sees that by itself.
    delete d.sites[RONDO].asksForPerson;
    const tab = d.host.port('signInBrowser').tabs.all.find((x) => x.pin?.why === 'challenge');
    await (tab?.page?.page ?? assert.fail('no page with the puzzle')).reload();
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.heard.at(-1)?.slice(-3000));
    assert.match(d.table(run), /180 EUR/);
    assert.ok(!d.hitsAt(RONDO).includes('/touched'));
    assert.equal(d.rows('SELECT end FROM task_runs WHERE run_id = ?', run)[0]?.['end'], 'partly');
  },
);

test(
  'first-settled: two places wait for the owner, and the run goes on at the one that they do first',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t, {
      sites: (all) => {
        all[RONDO].asksForPerson = true;
      },
    });
    const [, ...afterwards] = cars('Rondo');
    const { run, state } = await d.asks(
      ...[await d.thread(), ASKS, takesUp(), opens(LARKWING, SIGNS_IN), opens('Rondo')],
      ...[...fares(), ...cars('Kestrel'), ...cars('Wayline'), opens(LARKWING, SIGNS_IN)],
      // It asked for the sign-in, and what it gets is the page where the owner was first.
      ...[...afterwards, opens(LARKWING, SIGNS_IN), ...awards(), compares()],
      says('All five are compared.'),
    );
    assert.equal(state, 'needs_owner', d.heard.at(-1)?.slice(-3000));
    const lineOf = (label: string) => d.cardLines(run).find((x) => x.label === label);
    assert.equal(lineOf(LARKWING)?.note, 'Needs you: sign in');
    assert.equal(lineOf('Rondo')?.note, 'Needs you: a puzzle');

    delete d.sites[RONDO].asksForPerson;
    const tab = d.host.port('signInBrowser').tabs.all.find((x) => x.pin?.why === 'challenge');
    await (tab?.page?.page ?? assert.fail('no page with the puzzle')).reload();
    await until('the place that was solved is read, and the run waits for the other one', () => {
      const [now] = d.rows('SELECT state FROM runs WHERE id = ?', run);
      return lineOf('Rondo')?.state === 'done' && now?.['state'] === 'needs_owner';
    });
    assert.equal(lineOf(LARKWING)?.note, 'Needs you: sign in');
    await d.signsIn();
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.heard.at(-1)?.slice(-3000));
    assert.equal(lineOf(LARKWING)?.note, 'Done · 2 flights');
    assert.match(d.table(run), /180 EUR/);
    assert.match(d.table(run), /42,000/);
    // One card for each, and the page of the puzzle was not asked for a second time by the bot.
    assert.equal(d.rows("SELECT id FROM cards WHERE kind IN ('challenge', 'sign_in')").length, 2);
    // The third time is code's, which tries out whether it can go the same way by itself (L89f).
    assert.equal(d.hitsAt(RONDO).filter((path) => path === '/').length, 3);
  },
);

test(
  'planned-only, two-at-a-time: a third place waits, a code field takes nothing, and a place beside the plan is none',
  { skip: noChrome },
  async (t) => {
    const d = await travelDay(t);
    const { run, state } = await d.asks(
      ...[await d.thread(), ASKS, takesUp(), opens('Rondo'), opens('Farefinch'), opens('Wayline')],
      searches('Rondo', { ...OF_CARS, 'Company code': { input: 'place' } }),
      lookup('open', { source: 'partner.example' }),
      lookup('close', { source: 'Farefinch', why: 'page_changed' }),
      searches('Rondo', OF_CARS),
      // It says where, and code finds no figure there.
      lookup('read', {
        source: 'Rondo',
        kind: 'Cars',
        row: { role: 'heading' },
        cells: { total: { label: '999 EUR' } },
      }),
      ...[lookup('close', { source: 'Rondo', why: 'nothing_found' }), says('I found nothing.')],
    );
    assert.equal(state, 'succeeded', d.heard.at(-1)?.slice(-3000));
    const heard = d.heard.at(-1) ?? '';
    assert.match(heard, /two places are at work: read or close Rondo or Farefinch first/);
    assert.match(heard, /asks for something else than a value of the plan/);
    assert.match(heard, /that is no place of the task/);
    assert.match(heard, /no row with a total, points or cash stands there/);
    assert.equal(d.hitsAt(WAYLINE).length, 0);
    assert.deepEqual(
      d.hitsAt(RONDO).filter((p) => p.startsWith('/results')),
      ['/results?place=Lisbon&days=7&code='],
    );
    assert.equal(d.hitsAt(FAREFINCH).filter((p) => p.startsWith('/results')).length, 0);
    assert.ok(!d.web.net.asked.some((h) => h.includes('partner')));
    assert.equal(d.rows('SELECT id FROM task_offers WHERE run_id = ?', run).length, 0);
  },
);
