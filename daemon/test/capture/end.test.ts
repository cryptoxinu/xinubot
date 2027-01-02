import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownersWord } from '../../src/attention/less.ts';
import { TrackerEnds } from '../../src/capture/end.ts';
import { dayFrom, dayNumber } from '../../src/capture/series.ts';
import { itemOfCard } from '../../src/gateway/push/words.ts';
import { visibleCard } from '../../src/gateway/routes/cards.ts';
import { addAim } from '../../src/trackers/aims/rows.ts';
import { textOf } from '../../src/trackers/types.ts';
import { DEVICE } from '../support/temp-store.ts';
import { type CaptureLab, RUNS, captureLab, today } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
const RESTING = 'SELECT count(*) AS n FROM collections WHERE put_away_at IS NOT NULL';
const asked = (x: CaptureLab): string[] => x.openCards('question').map((c) => textOf(c.body['prompt']));

test('capture.end: after two weeks of silence one row asks, "Keep" waits longer, and with no answer it is put away', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  await x.away(13 * DAY);
  assert.deepEqual(asked(x), []);
  await x.away(DAY);
  assert.deepEqual(asked(x), ['Still tracking Runs?']);
  const [card] = x.openCards('question');
  assert.ok(card);
  assert.deepEqual(card.body['options'], ['Keep', 'Close']);
  assert.equal(x.count('SELECT count(*) AS n FROM cards WHERE id = ? AND thread_id = ?', card.id, thread), 1);
  // It stays one row: whatever a question may do else, this one makes no sound.
  const lowers = ownersWord({ read: (fn) => x.store.readTx(fn), decisions: null as never });
  const item = x.store.readTx((r) => itemOfCard(r, visibleCard(r, card.id, DEVICE)));
  assert.equal(lowers(item, 'notify', x.clock.now()), true);

  await x.picks('Keep');
  await x.away(13 * DAY);
  assert.deepEqual(asked(x), [], 'whoever keeps it is not asked again before as long a silence');
  await x.away(DAY);
  assert.deepEqual(asked(x), ['Still tracking Runs?']);
  await x.away(13 * DAY);
  assert.equal(x.count(RESTING), 0);
  await x.away(DAY);
  assert.equal(x.count(RESTING), 1);
  assert.deepEqual(asked(x), []);
  assert.equal(x.data().length, 1, 'its rows stay');
  await x.tell(thread, 'ran 6k');
  assert.equal(x.data().length, 1, 'and it reads no sentence any more');
  assert.equal(await x.hears(thread, 'start tracking runs'), 0, 'its name brings it back');
  assert.equal(await x.hears(thread, 'ran 6k'), 0);
  assert.equal(x.data().length, 2);
});

test('capture.end: "Close" puts it away with one line and Undo, and an entry answers the question by itself', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  await x.away(14 * DAY);
  assert.equal(asked(x).length, 1);
  assert.equal(await x.hears(thread, 'ran 6k'), 0);
  assert.deepEqual(asked(x), [], 'they go on, so nothing is asked');
  // Two entries that were 14 days apart: three times that is a silence.
  await x.away(42 * DAY);
  await x.picks('Close');
  assert.equal(x.count(RESTING), 1);
  assert.deepEqual(x.lines('tracker_stopped'), ['Stopped: Runs. What is there stays.']);
  await x.tapNotice('tracker_stopped');
  assert.equal(x.count(RESTING), 0);
  await x.away(DAY);
  assert.deepEqual(asked(x), [], 'it was just brought back');
});

test('capture.end: silence is measured by the usual distance, and of many trackers one is asked about in a day', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const swims = RUNS.replace('ran|run|jogged', 'swam');
  x.tracker('swims', swims);
  const thread = x.chat();
  for (let i = 0; i < 4; i++) {
    await x.hears(thread, 'ran 5k');
    if (i > 1) await x.hears(thread, 'swam 1k');
    if (i < 3) await x.away(10 * DAY);
  }
  await x.away(28 * DAY);
  assert.deepEqual(asked(x), [], 'three times ten days have not passed');
  await x.away(2 * DAY);
  assert.equal(asked(x).length, 1);
  await x.away(DAY);
  assert.deepEqual(asked(x).sort(), ['Still tracking Runs?', 'Still tracking Swims?']);
});

test('capture.end: a day or a goal that the owner has named is asked about once, and before the day silence is not', async (t) => {
  const x = await captureLab(t);
  const on = dayFrom(dayNumber(today(x)) + 30);
  x.tracker('runs', `${RUNS}ends: { on: '${on.toString()}' }\n`);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  await x.away(30 * DAY);
  assert.deepEqual(asked(x), []);
  await x.away(DAY);
  assert.deepEqual(asked(x), ['Runs was to end yesterday. Still tracking it?']);
  await x.hears(thread, 'ran 5k');
  await x.away(DAY);
  assert.deepEqual(asked(x), []);

  x.tracker(
    'swims',
    `${RUNS.replace('ran|run|jogged', 'swam')}ends: { goal: { field: distance, op: gte, value: 10 } }\n`,
  );
  await x.hears(thread, 'swam 6k');
  await x.away(DAY);
  assert.deepEqual(asked(x), []);
  await x.hears(thread, 'swam 4k');
  await x.away(DAY);
  assert.deepEqual(asked(x), ['Swims has reached 10 km. Still tracking it?']);
  await x.picks('Keep');
  await x.hears(thread, 'swam 4k');
  await x.away(DAY);
  assert.deepEqual(asked(x), []);
});

test('capture.end: a tracker that is no log ends by silence as well, and a list that reads no sentence does not', async (t) => {
  const x = await captureLab(t);
  const prices = `
fields:
  - { name: what, type: text }
  - { name: size, type: number }
key: [what]
writers: [primary]
`;
  x.tracker(
    'plants',
    `${prices}capture:
  - { words: ['{what}', 'measures', '{size}'], slots: [{ field: what, type: text }, { field: size, type: number }] }
`,
  );
  x.tracker('shelves', prices);
  const thread = x.chat();
  assert.equal(await x.hears(thread, 'the fern measures 20'), 0);
  await x.does(thread, 'The oak shelf is 90 wide', [
    'tracker',
    { op: 'upsert', collection: 'shelves', values: { what: 'oak', size: 90 } },
  ]);
  assert.deepEqual([x.records('plants').length, x.records('shelves').length], [1, 1]);
  await x.away(13 * DAY);
  // The row that is there changes, so they still keep it.
  assert.equal(await x.hears(thread, 'the fern measures 25'), 0);
  assert.equal(x.records('plants').length, 1);
  await x.away(13 * DAY);
  assert.deepEqual(asked(x), []);
  await x.away(DAY);
  assert.deepEqual(asked(x), ['Still tracking Plants?']);
  await x.hears(thread, 'the fern measures 30');
  await x.away(DAY);
  assert.deepEqual(asked(x), [], 'a new figure in its row answers the question');
  await x.away(14 * DAY);
  await x.away(14 * DAY);
  assert.equal(x.count(RESTING), 1);
  assert.deepEqual(asked(x), []);
});

test('capture.end: at retirement a timed aim supersedes only the question about silence', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  await x.away(14 * DAY);
  assert.deepEqual(asked(x), ['Still tracking Runs?']);
  const on = today(x);
  x.tracker('swims', `${RUNS.replace('ran|run|jogged', 'swam')}ends: { on: '${on}' }\n`);
  await x.hears(thread, 'swam 1k');
  await x.away(DAY);
  assert.equal(asked(x).length, 2);
  // Both questions were already open when the daemon found these aims on disk.
  const until = dayFrom(dayNumber(on) + 30).toString();
  const [entry] = x.records('runs');
  assert.ok(entry);
  x.tx((tx) => {
    // The earlier daemon did not yet mark the reason on the question.
    tx.prepare(
      "UPDATE cursors SET position = json_remove(position, '$.silence') WHERE account_id = 'question:tracker_end'",
    ).run([]);
    for (const collection of ['runs', 'swims'])
      addAim(tx, {
        ...{ collection, space: entry.space, bot: 'primary', said: 'msg_1', createdAt: x.clock.now() },
        what: { counts: 'entries', goal: { n: 5 }, where: [], since: on, from: on, start: 0, until },
      });
  });
  await x.away(14 * DAY);
  assert.deepEqual(asked(x), []);
  assert.equal(x.count(RESTING), 1);
  const kept = "SELECT count(*) AS n FROM collections WHERE slug = 'runs' AND asked_card IS NULL";
  assert.equal(x.count(`${kept} AND put_away_at IS NULL`), 1);
});

test('capture.end: a "Close" that nobody has carried out yet is not undone by the look of the day', async (t) => {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  await x.hears(x.chat(), 'ran 5k');
  await x.away(14 * DAY);
  const [card] = x.openCards('question');
  assert.ok(card);
  // The daemon stopped between the tap and what follows from it, and the look comes first after the start.
  x.tx((tx) => {
    tx.updateCard(card.id, {
      ...{ state: 'resolved', resolvedBy: DEVICE, body: { ...card.body, answer: 'Close' } as never },
    });
    new TrackerEnds(x.clock).look(tx);
  });
  await x.wait(1);
  assert.equal(x.count(RESTING), 1);
  assert.deepEqual(x.lines('tracker_stopped'), ['Stopped: Runs. What is there stays.']);
});
