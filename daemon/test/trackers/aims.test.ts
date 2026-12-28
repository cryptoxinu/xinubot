import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject, View } from '@xinu/proto';
import { addAim, findAim } from '../../src/trackers/aims/rows.ts';
import { calls, seen, uses } from '../documents/support/talk.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type TrackerDay, trackerDay } from './support/day.ts';

/** What the owner wants to reach, through the whole daemon and over months (R-653). */

const BOOKS = `
fields:
  - { name: title, type: text }
  - { name: read_on, type: date }
key: [title]
writers: [primary]
`;
const RUNS = `
fields:
  - { name: date, type: date }
  - { name: distance, type: number }
  - { name: ref, type: text }
key: [ref]
writers: [primary]
capture:
  - { words: ['ran|jogged'], slots: [{ field: distance, type: number, unit: km }] }
`;
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
const aim = (args: JsonObject): Turn => calls('tracker', { op: 'aim', ...args });

interface AimDay extends TrackerDay {
  /** The owner says it in a talk of its own, and the model answers with these. */
  tells(words: string, ...turns: Turn[]): Promise<void>;
  /** Ten in the morning of this day, and the look of nine o'clock is over. */
  comes(day: string): Promise<void>;
  /** The owner writes a row by hand. Gives its id. */
  writes(slug: string, values: JsonObject, of?: { recordId: string; rev: number }): Promise<string>;
  /** What was said of aims in this way, the oldest first. */
  heard(...codes: string[]): string[];
  aims(): Record<string, unknown>[];
}
async function aimDay(t: TestContext, first: string): Promise<AimDay> {
  const at = (day: string): number => {
    const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
    return new Date(year, month - 1, date, 10).getTime();
  };
  const queue: Turn[] = [];
  const d = (await trackerDay(t, () => queue.shift() ?? says('All right.'), {
    clockOff: at(first) - Date.now(),
  })) as AimDay;
  d.tells = async (words, ...turns) => {
    queue.push(...turns, says('Good.'));
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', d.lines.slice(-8).join(''));
    assert.deepEqual(queue, [], seen().slice(-1500));
  };
  d.comes = async (day) => {
    const moment = at(day);
    await d.waited(moment - d.host.clock.now());
    await until(`the look of ${day}`, () => {
      const [job] = d.rows("SELECT last_run_at FROM system_jobs WHERE name = 'trackers.aims'");
      return Number(job?.['last_run_at'] ?? 0) >= moment;
    });
  };
  d.writes = async (slug, values, of) => {
    const op = { type: 'upsert', ...of, values };
    const { id } = await d.phone.change('POST', `/trackers/personal/${slug}/records`, { op });
    return id as string;
  };
  d.heard = (...codes) =>
    d
      .rows("SELECT body FROM cards WHERE kind = 'notice' ORDER BY id")
      .map((c) => JSON.parse(String(c['body'])) as { code: string; text: string })
      .flatMap((n) => (codes.includes(n.code) ? [n.text] : []));
  d.aims = () => d.rows('SELECT n, what, told, dropped_at FROM aims ORDER BY n');
  return d;
}
const SPOKEN = ['aim_behind', 'aim_reached', 'aim_over'];
const READ: JsonObject = {
  ...{ collection: 'books', goal: 20, counts: 'entries', until: 'this_year' },
  words: { number: '20 books', time: 'this year' },
};
/** The one drawn card, as the phone reads it now. */
async function shownNow(d: AimDay): Promise<Json[]> {
  const [row] = d.rows('SELECT id FROM views ORDER BY id DESC');
  const { view } = (await d.phone.call('GET', `/views/${String(row?.['id'])}`)) as unknown as { view: View };
  return view.blocks.map((b) =>
    b.type === 'stat' ? [b.label, b.value, b.goal ?? null, b.note ?? null] : b.type,
  ) as Json[];
}

test('daemon.aims: "20 books this year" is one line, then silence, and a word only when it falls behind and when it is reached', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  d.tracker('books', BOOKS);
  await d.tells('I want to read 20 books this year', aim(READ));
  assert.deepEqual(d.heard('aim_set'), [
    'An aim: Books, 20 this year. 0 so far. You hear of it only when it falls behind or is reached.',
  ]);
  assert.deepEqual(
    d.rows("SELECT id FROM cards WHERE kind IN ('approval', 'question')"),
    [],
    'nobody is asked',
  );
  await d.writes('books', { title: 'One', read_on: '2027-01-20' });
  await d.writes('books', { title: 'Two', read_on: '2027-02-10' });
  const asked = d.script.seen.length;
  for (const day of ['2027-02-11', '2027-03-15', '2027-04-04']) await d.comes(day);
  assert.deepEqual(d.heard(...SPOKEN), [], 'on course there is nothing to say');
  await d.comes('2027-04-05');
  const behind = 'Books: 2 of 20 this year. On course would be 5 by now. 271 days are left.';
  assert.deepEqual(d.heard(...SPOKEN), [behind]);
  for (const day of ['2027-04-06', '2027-05-10']) await d.comes(day);
  assert.deepEqual(d.heard(...SPOKEN), [behind], 'it is said once');
  assert.equal(d.script.seen.length, asked, 'no model was asked for any of it');

  await d.tells('How are my books going?', uses('send_card', { op: 'view', view: { ready: 'aims' } }));
  assert.deepEqual(await shownNow(d), [['Books', 2, 20, 'this year. Behind: 6 would be on course']]);
  for (const n of [3, 4, 5, 6, 7, 8]) await d.writes('books', { title: `No ${n}`, read_on: '2027-05-09' });
  assert.deepEqual(
    await shownNow(d),
    [['Books', 8, 20, 'this year. On course']],
    'the card follows the rows',
  );

  // Back on course, it can fall behind once more.
  for (const day of ['2027-05-11', '2027-07-22']) await d.comes(day);
  assert.equal(d.heard(...SPOKEN).length, 1);
  await d.comes('2027-07-23');
  assert.equal(d.heard('aim_behind').length, 2);
  for (let n = 9; n <= 20; n += 1) await d.writes('books', { title: `No ${n}`, read_on: '2027-07-23' });
  await until('it is told at once', () => d.heard('aim_reached').length > 0);
  assert.deepEqual(d.heard('aim_reached'), ['Reached. Books: 20 of 20 this year.']);
  await d.writes('books', { title: 'One more', read_on: '2027-07-24' });
  for (const day of ['2027-08-10', '2028-01-02']) await d.comes(day);
  assert.equal(d.heard(...SPOKEN).length, 3, 'and never again, also when the year is over');
  assert.equal(d.aims()[0]?.['dropped_at'] === null, false, 'it stands in no list any more');
});

test('daemon.aims: two aims on one tracker, a wrong row that is put right, a change, an Undo, and an end with the tracker', async (t) => {
  // A Monday.
  const d = await aimDay(t, '2027-01-04');
  d.tracker('runs', RUNS);
  await d.tells(
    'I want 100 km by the end of March, and to go three times a week',
    aim({
      ...{ collection: 'runs', goal: 100, unit: 'km', counts: 'sum', field: 'distance', until: 'month:3' },
      words: { number: '100 km', time: 'by the end of March' },
    }),
    aim({
      ...{ collection: 'runs', goal: 3, counts: 'entries', every: 'week' },
      words: { number: 'three times', time: 'a week' },
    }),
  );
  assert.deepEqual(d.heard('aim_set'), [
    'An aim: Runs, 100 km by 31 March. It counts from today. You hear of it only when it falls behind or is reached.',
    'An aim: Runs, 3 every week. 0 so far. You hear of it only when it falls behind or is reached.',
  ]);
  // Thirty where it was three.
  const recordId = await d.writes('runs', { ref: 'a', date: '2027-01-05', distance: 30 });
  await d.comes('2027-01-11');
  const week = 'Runs: 1 of 3. That was the week up to 10 January 2027.';
  assert.deepEqual(d.heard(...SPOKEN), [week]);
  await d.tells('What do I track?', calls('tracker', { op: 'list' }));
  const [tracker] = d.told()['trackers'] as { aims: JsonObject[] }[];
  assert.deepEqual(tracker?.aims, [
    { aim: 1, says: 'Runs: 30 km of 100 km by 31 March. On course.' },
    { aim: 2, says: 'Runs: 0 of 3 every week. On course.' },
  ]);
  await d.writes('runs', { distance: 3 }, { recordId, rev: 1 });
  await d.comes('2027-01-15');
  assert.deepEqual(d.heard(...SPOKEN), [week]);
  await d.comes('2027-01-16');
  const slow = 'Runs: 0 of 3 every week. On course would be 2 by now. 2 days are left.';
  assert.deepEqual(d.heard(...SPOKEN), [week, slow], 'both are behind, and one is told a day');
  await d.comes('2027-01-17');
  const far = 'Runs: 3 km of 100 km by 31 March. On course would be 15 km by now. 74 days are left.';
  assert.deepEqual(d.heard(...SPOKEN), [week, slow, far], 'by the row as it is now');

  await d.tells('Make it 60 km', aim({ aim: 1, goal: 60, unit: 'km', words: { number: '60 km' } }));
  assert.equal(
    d.heard('aim_set').at(-1),
    'Runs: the aim is 60 km by 31 March now. It was 100 km by 31 March. 3 km so far. You hear of it only when it falls behind or is reached.',
  );
  const goals = (): unknown[] =>
    d
      .aims()
      .map((a) => [
        (JSON.parse(String(a['what'])) as { goal: { n: number } }).goal.n,
        a['dropped_at'] === null,
      ]);
  assert.deepEqual(goals(), [
    [60, true],
    [3, true],
  ]);
  await d.taps(d.notice('aim_set').id, 'undo');
  assert.deepEqual(goals()[0], [100, true]);
  await d.tells('Never mind the three times a week', aim({ aim: 2, drop: true }));
  assert.deepEqual(d.heard('aim_dropped'), ['Runs, 3 every week: this is no aim any more.']);
  assert.deepEqual(goals()[1], [3, false]);
  await d.taps(d.notice('aim_dropped').id, 'undo');
  assert.deepEqual(goals()[1], [3, true]);

  // A number that the owner has not said becomes no aim.
  await d.tells(
    'How far did I get?',
    aim({ aim: 1, goal: 500, unit: 'km', words: { number: '500 km' } }),
    aim({
      collection: 'runs',
      goal: 5,
      counts: 'entries',
      every: 'month',
      words: { number: 'How far', time: 'get' },
    }),
  );
  assert.match(seen(), /do not stand in their message/);
  assert.match(seen(), /is the number that the owner says/);
  assert.deepEqual(goals(), [
    [100, true],
    [3, true],
  ]);

  // A log that somebody has an aim with is not asked about after two weeks of silence.
  await d.comes('2027-02-10');
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'question'"), []);

  const before = d.heard(...SPOKEN).length;
  d.store.tx((tx) => {
    d.host.port('homeRepo').commitIn(tx, {
      ...{ verb: 'remove', origin: 'owner', actor: { kind: 'system', job: 'test' } },
      files: [{ path: 'spaces/personal/trackers/runs.yaml', text: null }],
    });
  });
  assert.deepEqual(d.aims(), [], 'they go with their tracker');
  await d.comes('2027-04-02');
  assert.equal(d.heard(...SPOKEN).length, before);
});

test('daemon.aims: "3,000 more by June" is held against all accounts, says nothing while nobody writes, and a purge takes every word of it', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  const has = (name: string, minor: number): Turn =>
    calls('tracker', {
      ...{ op: 'upsert', collection: 'money-accounts', key: { name } },
      values: { balance: { minor, currency: 'EUR' } },
    });
  await d.tells(
    'Savings are at 1000 euros and current is at 500 euros, as of today',
    has('Savings', 100_000),
    has('Current', 50_000),
  );
  await d.tells(
    'I want to put 3,000 euros more aside by June',
    aim({
      ...{ collection: 'money-accounts', goal: 3000, counts: 'more', field: 'balance', until: 'month:6' },
      words: { number: '3,000 euros more', time: 'by June' },
    }),
  );
  assert.deepEqual(d.heard('aim_set'), [
    'An aim: Money accounts, 4500.00 EUR by 30 June. It stands at 1500.00 EUR. You hear of it only when it falls behind or is reached.',
  ]);
  await d.tells('Show me where I am', uses('send_card', { op: 'view', view: { ready: 'aims' } }));
  assert.deepEqual(await shownNow(d), [['Money accounts', 1500, 4500, 'by 30 June. On course']]);
  await d.comes('2027-04-30');
  assert.deepEqual(d.heard(...SPOKEN), [], 'nobody has written down a figure since');
  const [savings] = d.rows("SELECT id, rev FROM records WHERE data LIKE '%Savings%'");
  const of = { recordId: String(savings?.['id']), rev: Number(savings?.['rev']) };
  await d.writes('money-accounts', { balance: { minor: 110_000, currency: 'EUR' } }, of);
  await d.comes('2027-05-01');
  const [behind, ...more] = d.heard(...SPOKEN);
  assert.match(
    behind ?? '',
    /^Money accounts: 1600\.00 EUR, and the aim is 4500\.00 EUR by 30 June\. On course would be 34\d\d\.00 EUR by now\. 61 days are left\.$/,
  );
  assert.deepEqual(more, []);
  await d.writes(
    'money-accounts',
    { balance: { minor: 420_000, currency: 'EUR' } },
    { ...of, rev: of.rev + 1 },
  );
  await until('it is reached', () => d.heard('aim_reached').length === 1);

  const [said] = d.rows('SELECT said FROM aims');
  const purger = d.host.port('purger');
  const all = await purger.gather([String(said?.['said'])]);
  d.store.tx((tx) => purger.begin(tx, all, false));
  await purger.resume();
  await until('the aim is gone', () => d.aims().length === 0);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE body LIKE '%4500%'"), []);
  assert.deepEqual(d.rows("SELECT id FROM views WHERE body LIKE '%4500%'"), []);
  assert.deepEqual(d.rows("SELECT seq FROM events WHERE payload LIKE '%4500.00%'"), []);
});

const WEEKLY: JsonObject = {
  ...{ collection: 'books', counts: 'entries', goal: 3, every: 'week', until: 'weekday:7' },
  words: { number: '3', time: 'a week until Sunday' },
};

for (const [name, args, words = 'Read 20 books this year'] of [
  ['part of a number', { goal: 2, words: { number: '2' } }],
  ['part of a spoken number', { goal: 2, words: { number: 'two' } }, 'Read twenty two books'],
  ['a different period', { until: 'next_month', words: { number: '20', time: 'this year' } }],
  ['an unsaid recurrence', { every: 'week', words: { number: '20', time: 'books' } }],
] as const) {
  test(`daemon.aims: the quote cannot supply ${name}`, async (t) => {
    const d = await aimDay(t, '2027-01-04');
    d.tracker('books', BOOKS);
    const base = { collection: 'books', counts: 'entries', goal: 20 };
    await d.tells(words, aim({ ...base, ...args }));
    assert.deepEqual(d.aims(), []);
    assert.deepEqual(d.heard('aim_set'), []);
  });
}

test('daemon.aims: the first aim starts Trips without inventing a journey', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  assert.deepEqual(d.rows("SELECT slug FROM collections WHERE slug = 'trips'"), []);
  await d.tells(
    'I want to take 4 trips this year',
    aim({ ...READ, collection: 'trips', goal: 4, words: { number: '4 trips', time: 'this year' } }),
  );
  assert.equal(d.aims().length, 1);
  assert.equal((await d.page('trips')).total, 0);
  assert.deepEqual(d.rows('SELECT id FROM record_history'), []);
  const [card] = d.rows("SELECT labels FROM cards WHERE body ->> 'code' = 'aim_set'");
  const labels = JSON.parse(String(card?.['labels'])) as JsonObject;
  assert.equal(labels['private'], true);
  assert.deepEqual(labels['privateSources'], ['tracker:personal/trips']);
  await d.tells('Show my aims', uses('send_card', { op: 'view', view: { ready: 'aims' } }));
  assert.deepEqual(await shownNow(d), [['Trips', 0, 4, 'this year. On course']]);
});

test('daemon.aims: a timed aim withdraws an open silence question immediately', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  d.tracker('runs', RUNS);
  await d.thread();
  await d.writes('runs', { ref: 'a', date: '2027-01-04', distance: 5 });
  await d.comes('2027-01-19');
  const [card] = d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  assert.ok(card);
  await d.tells(
    'I want 3 runs a week',
    aim({
      ...{ collection: 'runs', goal: 3, counts: 'entries', every: 'week' },
      words: { number: '3 runs', time: 'a week' },
    }),
  );
  assert.equal(d.aims().length, 1);
  const [after] = d.rows('SELECT state FROM cards WHERE id = ?', String(card['id']));
  assert.equal(after?.['state'], 'superseded');
  await d.comes('2027-02-03');
  const [runs] = d.rows("SELECT asked_card, put_away_at FROM collections WHERE slug = 'runs'");
  assert.deepEqual([runs?.['asked_card'], runs?.['put_away_at']], [null, null]);
});

test('daemon.aims: moving next month to this Friday counts from today with a new baseline', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  d.tracker('books', BOOKS);
  await d.writes('books', { title: 'One', read_on: '2027-01-04' });
  await d.tells(
    'Read 20 books next month',
    aim({ ...READ, until: 'next_month', words: { number: '20 books', time: 'next month' } }),
  );
  const what = () => d.store.readTx((r) => findAim(r, 1)?.what);
  const first = what();
  assert.ok(first);
  assert.equal(first.since, '2027-02-01');
  assert.equal(first.start, 0);
  await d.tells('By this Friday', aim({ aim: 1, until: 'weekday:5', words: { time: 'this Friday' } }));
  const edited = what();
  assert.deepEqual(
    [edited?.since, edited?.from, edited?.until, edited?.start],
    ['2027-01-04', '2027-01-04', '2027-01-08', 1],
  );
  await d.taps(d.notice('aim_set').id, 'undo');
  assert.deepEqual(what(), first);
});

for (const change of ['deadline', 'recurrence'] as const) {
  test(`daemon.aims: changing just the ${change} keeps the rest of the schedule`, async (t) => {
    const d = await aimDay(t, '2027-01-04');
    d.tracker('books', BOOKS);
    await d.tells('Read 3 books a week until Sunday', aim(WEEKLY));
    if (change === 'deadline')
      await d.tells('Until June', aim({ aim: 1, until: 'month:6', words: { time: 'Until June' } }));
    else await d.tells('Make it monthly', aim({ aim: 1, every: 'month', words: { time: 'monthly' } }));
    const what = d.store.readTx((r) => findAim(r, 1)?.what);
    assert.deepEqual(
      [what?.every, what?.until],
      change === 'deadline' ? ['week', '2027-06-30'] : ['month', '2027-01-10'],
    );
  });
}

test('daemon.aims: the final Sunday ends once on Monday and no new week starts', async (t) => {
  const d = await aimDay(t, '2027-01-04');
  d.tracker('books', BOOKS);
  await d.tells('Read 3 books a week until Sunday', aim(WEEKLY));
  await d.writes('books', { title: 'A', read_on: '2027-01-05' });
  await d.comes('2027-01-11');
  assert.deepEqual(d.heard(...SPOKEN), ['Books: 1 of 3. That was the week up to 10 January 2027.']);
  assert.ok(d.aims()[0]?.['dropped_at']);
});

for (const reason of ['full', 'duplicate', 'edited'] as const) {
  test(`daemon.aims: Undo respects the active aims when ${reason}`, async (t) => {
    const d = await aimDay(t, '2027-01-04');
    d.tracker('books', BOOKS);
    await d.tells('Read 20 books this year', aim(READ));
    if (reason === 'edited')
      await d.tells('By June', aim({ aim: 1, until: 'month:6', words: { time: 'By June' } }));
    else await d.tells('Drop my aim', aim({ aim: 1, drop: true }));
    const card = d.notice(reason === 'edited' ? 'aim_set' : 'aim_dropped').id;
    if (reason === 'full') {
      d.store.tx((tx) => {
        const first = findAim(tx, 1);
        assert.ok(first);
        for (let day = 1; day <= 20; day++) {
          const until = `2027-02-${String(day).padStart(2, '0')}`;
          addAim(tx, { ...first, what: { ...first.what, until } });
        }
      });
    } else await d.tells('Read 20 books this year', aim(READ));
    const before = d.aims();
    assert.equal(before.length, reason === 'full' ? 21 : 2);
    await assert.rejects(d.taps(card, 'undo'), { code: 'conflict' });
    assert.deepEqual(d.aims(), before);
    await d.tells('Drop the second one', aim({ aim: 2, drop: true }));
    await d.taps(card, 'undo');
    assert.equal(d.aims()[0]?.['dropped_at'], null);
    assert.equal(
      d.store.readTx((r) => findAim(r, 1)?.what.until),
      '2027-12-31',
    );
  });
}
