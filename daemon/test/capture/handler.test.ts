import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { MessageBlock } from '@xinu/proto';
import { textOf } from '../../src/trackers/types.ts';
import { RUNS, captureLab, today } from './support/lab.ts';

const COFFEES = `
fields:
  - { name: date, type: date }
  - { name: price, type: money }
  - { name: ref, type: text }
key: [ref]
writers: [primary]
capture:
  - { words: ['coffee|coffees'], slots: [{ field: price, type: money, unit: EUR }] }
`;

const PRICES = RUNS.replace(
  '{ name: distance, type: number }',
  '{ name: what, type: text }\n  - { name: price, type: money }',
).replace(
  "{ words: ['ran|run|jogged'], slots: [{ field: distance, type: number, unit: km }] }",
  "{ words: ['{what}', 'cost', '{price}'], slots: [{ field: what, type: text }, { field: price, type: money }] }",
);

test('capture.handler: a sentence that is an entry is a row of the owner with no request, in the thread of any bot', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('coffees', COFFEES);
  x.bot('ada');
  assert.equal(
    await x.hears(x.chat({ bot: 'ada' }), 'ran five k'),
    0,
    'ada may not write there, and the owner may',
  );
  assert.equal(await x.hears(x.chat(), 'coffee 4,20'), 0);
  assert.deepEqual(x.data(), [{ date: today(x), distance: 5 }]);
  assert.deepEqual(x.data('coffees'), [{ date: today(x), price: { minor: 420, currency: 'EUR' } }]);
  assert.deepEqual(
    [...x.records('runs'), ...x.records('coffees')].map((r) => r.origin),
    ['owner', 'owner'],
  );
  assert.deepEqual(x.lines(), ['Runs: 5 km, today.', 'Coffees: 4.20 EUR, today.']);
  await x.tapNotice('tracker_entry');
  assert.deepEqual(x.data(), [], 'the Undo of the line takes its row back');
});

test('capture.handler: whatever is left over, asks, belongs elsewhere or was written by another goes to the model, with no row', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  for (const text of [
    'Ran 5k with Tom',
    'Did I run 5k',
    'ran 5k?',
    'From now on I run 5k',
    'Remind me that I ran 5k',
    'ran 5k, and always log my runs like this',
    'remember that I ran 5k',
    'add ran 5k to the wiki',
  ]) {
    const from = x.requests();
    await x.tell(thread, text);
    assert.equal(x.requests() - from, 1, text);
    assert.deepEqual(x.data(), [], text);
  }
  const pasted: MessageBlock[] = [{ type: 'text', text: 'Ran 5k', inputKind: 'pasted' }];
  await x.tell(thread, pasted);
  assert.deepEqual(x.data(), [], 'nothing is written from a text of somebody else');
  // The tracker of another space is not asked.
  await x.tell(x.chat({ space: 'personal' }), 'Ran 5k');
  assert.deepEqual(x.data(), []);
});

test('capture.handler: what is to be remembered or told is no entry, although a tracker would take all of it', async (t) => {
  const x = await captureLab(t);
  x.tracker('prices', PRICES);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'the plumber cost 240 euros'), 0);
  assert.equal(x.data('prices').length, 1);
  await x.tell(thread, 'Remember: the plumber cost 240 euros');
  assert.equal(x.data('prices').length, 1, 'that is a memory');
});

test('capture.handler: when two trackers fit, code asks one short question, and its answer writes the row', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('training', RUNS);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'ran 5k'), 0);
  assert.deepEqual([x.data(), x.data('training')], [[], []], 'code never picks');
  const [question, ...more] = x.openCards('question');
  assert.deepEqual(more, []);
  assert.deepEqual(question?.body, {
    ...{ prompt: 'Where does it go?', options: ['Runs', 'Training'], allowFreeText: false },
  });
  // The next day it is still the run of the day on which it was said.
  const day = today(x);
  await x.away(24 * 60 * 60_000);
  await x.picks('Training');
  assert.deepEqual([x.data(), x.data('training')], [[], [{ date: day, distance: 5 }]]);
  assert.deepEqual(x.lines(), ['Training: 5 km, yesterday.']);
  assert.equal(x.count("SELECT count(*) AS n FROM cursors WHERE account_id LIKE 'capture:message:%'"), 0);

  // Its line belongs to no run. It goes with the message all the same.
  const said = x.store.readTx((r) => r.prepare("SELECT id FROM messages WHERE role = 'owner'").all());
  const purger = x.port('purger');
  const found = await purger.gather(said.map((m) => textOf(m['id'] as string)));
  await purger.written(x.tx((tx) => purger.begin(tx, found, false)));
  await purger.idle();
  assert.deepEqual([x.data('training'), x.lines()], [[], []]);
});

test('capture.correct: "no, 6" puts the entry right for ten minutes, and later it goes to the model', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  const [row] = x.records('runs');
  assert.ok(row);
  await x.wait(9 * 60_000);
  assert.equal(await x.hears(thread, 'No, 6'), 0);
  assert.deepEqual(x.data(), [{ date: today(x), distance: 6 }]);
  assert.equal(x.revisions(row.id).length, 2, 'it is a new revision of the same row');
  assert.equal(x.lines().at(-1), 'Runs: 6 km, today. It was 5 km.');
  for (const [text, distance] of [
    ['sorry, it was 6.5 km', 6.5],
    ['7 not 6.5', 7],
    ['make it eight', 8],
    ['nein, 9', 9],
  ] as const) {
    assert.equal(await x.hears(thread, text), 0, text);
    assert.equal(x.data()[0]?.['distance'], distance, text);
  }
  assert.equal(await x.hears(thread, 'no, yesterday'), 0);
  assert.notEqual(x.data()[0]?.['date'], today(x));

  await x.wait(11 * 60_000);
  const from = x.requests();
  await x.tell(thread, 'No, 10');
  assert.equal(x.requests() - from, 1);
  assert.equal(x.data()[0]?.['distance'], 9);
});

test('capture.correct: a number that says nothing of the entry, or comes behind other words, changes no row', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  for (const text of ['6', 'no, 6 euros', 'no, 6 people came', 'no thanks', '7 not 6']) {
    await x.hears(thread, 'ran 5k');
    await x.tell(thread, text);
    assert.ok(
      x.data().every((d) => d['distance'] === 5),
      text,
    );
  }
  await x.hears(thread, 'ran 5k');
  await x.tell(thread, 'How is the weather');
  await x.tell(thread, 'no, 6');
  assert.ok(
    x.data().every((d) => d['distance'] === 5),
    'the bot has spoken of something else since',
  );
});

test('capture.correct: after the clock was put back it is still the newest line, and what the bot said since counts', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  const ran = (): unknown[] => x.data().map((d) => d['distance']);
  // The price of a model has a day too, and stays in the past.
  x.clock.set(7 * 60 * 60_000);
  await x.hears(thread, 'ran 5k');
  x.clock.set(-3 * 60 * 60_000);
  await x.hears(thread, 'ran 7k');
  assert.equal(await x.hears(thread, 'no, 8'), 0);
  assert.deepEqual(ran().toSorted(), [5, 8], 'the entry right above');

  x.clock.set(-3 * 60 * 60_000);
  await x.tell(thread, 'How is the weather');
  await x.tell(thread, 'no, 6');
  assert.deepEqual(ran().toSorted(), [5, 8], 'the bot has spoken of something else since');
});

test('capture.correct: what was paid stays paid', async (t) => {
  const x = await captureLab(t);
  const thread = x.chat();
  await x.hears(thread, 'paid the plumber 240 euros');
  assert.equal(await x.hears(thread, 'no, 250'), 0);
  assert.deepEqual(x.records('money-transactions')[0]?.data['amount'], { minor: -25000, currency: 'EUR' });
  assert.equal(x.lines().at(-1), 'Paid: 250.00 EUR, plumber, today. It was 240.00 EUR.');
});

test('capture.words: "stop tracking runs" and "start it again" end and bring back a tracker with one line, Undo and no request', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  assert.equal(await x.hears(thread, 'Stop tracking my runs.'), 0);
  assert.deepEqual(x.lines('tracker_stopped'), ['Stopped: Runs. What is there stays.']);
  await x.tell(thread, 'ran 6k');
  assert.equal(x.data().length, 1, 'its patterns read nothing any more');

  assert.equal(await x.hears(thread, 'track running again'), 0);
  assert.deepEqual(x.lines('tracker_again'), ['Runs: I write it down again.']);
  assert.equal(await x.hears(thread, 'ran 7k'), 0);
  assert.equal(x.data().length, 2);

  assert.equal(await x.hears(thread, 'stop tracking it'), 0);
  assert.equal(await x.hears(thread, 'start it again'), 0);
  assert.equal(await x.hears(thread, 'stop logging runs'), 0);
  await x.tapNotice('tracker_stopped');
  const resting = 'SELECT count(*) AS n FROM collections WHERE put_away_at IS NOT NULL';
  assert.equal(x.count(resting), 0, 'the newest or the oldest of these lines, its Undo keeps it');
  await x.tell(thread, 'stop tracking my parcel');
  assert.equal(x.count(resting), 0, 'no tracker has this name, so the model hears it');
  const said = x.openCards('notice').map((c) => textOf(c.body['text']));
  for (const line of said) assert.doesNotMatch(line, /distance|field|setting|tracker|\/|_/u, line);
});

/** "Ran 5k" fits two trackers, and the question which of them stands open. */
async function askedWhich(t: TestContext) {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('training', RUNS);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'ran 5k'), 0);
  const said = (): string[] =>
    x.store
      .readTx((r) =>
        r
          .prepare("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n")
          .all([thread]),
      )
      .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((b) => b.text));
  assert.equal(said().length, 1);
  return { x, thread, lastSaid: () => said().slice(1) };
}
const CHANGED = 'I wrote nothing down, as that log has changed since. Say it once more, please.';

test('capture.chosen: a tracker that was put away while the question stood open takes the row, and is kept again', async (t) => {
  const { x, lastSaid } = await askedWhich(t);
  await x.hears(x.chat(), 'stop tracking training');
  await x.picks('Training');
  assert.deepEqual([x.data(), x.data('training')], [[], [{ date: today(x), distance: 5 }]]);
  assert.equal(x.count('SELECT count(*) AS n FROM collections WHERE put_away_at IS NOT NULL'), 0);
  assert.deepEqual(lastSaid(), []);
});

test('capture.chosen: what the other tracker makes of the sentence by now does not matter', async (t) => {
  const { x } = await askedWhich(t);
  // "ran 5k" is a distance or a number of laps there, and nobody can tell which.
  const laps = "  - { words: ['ran'], slots: [{ field: laps, type: number, unit: km }] }\n";
  const fields = RUNS.replace('  - { name: ref', '  - { name: laps, type: number }\n  - { name: ref');
  x.tracker('runs', `${fields}${laps}`);
  await x.picks('Training');
  assert.deepEqual(x.data('training'), [{ date: today(x), distance: 5 }]);
});

test('capture.chosen: when the tracker reads the sentence no more, or is gone, a line says that nothing was written', async (t) => {
  for (const change of ['reads other words', 'is gone']) {
    const { x, lastSaid } = await askedWhich(t);
    if (change === 'is gone') x.put({ 'spaces/work/trackers/training.yaml': null });
    else x.tracker('training', RUNS.replace('ran|run|jogged', 'swam'));
    await x.picks('Training');
    assert.deepEqual([x.records('runs'), x.records('training')], [[], []], change);
    assert.deepEqual(lastSaid(), [CHANGED], change);
    assert.equal(x.count("SELECT count(*) AS n FROM cursors WHERE account_id LIKE 'capture:message:%'"), 0);
  }
});
