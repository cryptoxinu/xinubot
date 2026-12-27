import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, JsonObject, NoticeCard } from '@xinu/proto';
import { calls } from '../documents/support/talk.ts';
import { answers, pictureDaemon } from '../pictures/support/whole.ts';
import { until } from '../support/model-lab.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { FIRST, RUNS } from './support/lab.ts';

const DAY = 24 * 60 * 60_000;
const notices = (d: WholeDaemon) =>
  d.rows("SELECT id, body FROM cards WHERE kind = 'notice' ORDER BY id").map((c) => ({
    ...{ id: String(c['id']) },
    ...(JSON.parse(String(c['body'])) as NoticeCard),
  }));
const lines = (d: WholeDaemon): string[] =>
  notices(d).flatMap((n) => (n.code === 'tracker_entry' ? [n.text] : []));
const questions = (d: WholeDaemon): string[] =>
  d
    .rows("SELECT body FROM cards WHERE kind = 'question' AND state = 'open'")
    .map((c) => (JSON.parse(String(c['body'])) as { prompt: string }).prompt);
const rowsOf = (d: WholeDaemon, slug: string) =>
  d.rows(
    'SELECT data, rev, origin FROM records WHERE collection = ? AND deleted_at IS NULL ORDER BY id',
    slug,
  );

test('daemon.capture: "Ran 5k" three times, a receipt, "no, 6" and weeks of silence, with one request to a model in all', async (t) => {
  let day = '';
  // Xinu Host is the one of the tests, and what reads, judges and keeps its words is as it ships.
  const d = await pictureDaemon(t, [calls('tracker', FIRST)]);
  assert.equal(await d.host.need('capture'), 'ready', d.lines.slice(-8).join(''));
  const thread = await d.thread();
  for (const words of ['Ran 5k', 'Ran 5k', 'ran five k'])
    assert.equal(await d.ask(thread, words), 'succeeded', words);
  assert.equal(await d.ask(thread, 'No, 6'), 'succeeded');
  const runs = rowsOf(d, 'runs').map((r) => {
    const { distance, date } = JSON.parse(String(r['data'])) as { distance: number; date: string };
    day = date;
    return [distance, r['rev'], r['origin']];
  });
  assert.deepEqual(runs, [
    [5, 1, 'owner'],
    [5, 1, 'owner'],
    [6, 2, 'owner'],
  ]);

  const text = `Café Morgenrot\n${day}\nSumme EUR 11,20\nKartenzahlung`;
  await d.shows(thread, 'Log this receipt', { ...d.eyes.picture({ text }), name: 'IMG_0001.HEIC' });
  const [paid, ...more] = rowsOf(d, 'money-transactions');
  assert.deepEqual(more, []);
  const receipt = JSON.parse(String(paid?.['data'])) as Record<string, Json>;
  assert.deepEqual([receipt['amount'], receipt['date']], [{ minor: -1120, currency: 'EUR' }, day]);
  assert.deepEqual(lines(d), [
    'Started a log: Runs. 5 km, today.',
    'Runs: 5 km, today.',
    'Runs: 5 km, today.',
    'Runs: 6 km, today. It was 5 km.',
    'Paid: 11.20 EUR, Café Morgenrot, today.',
  ]);
  assert.deepEqual(questions(d), []);
  assert.equal(d.script.seen.length, 1, 'only the first sentence was read by a model');

  // The Undo of the line takes the receipt back, from the phone.
  const last = notices(d).at(-1) ?? assert.fail();
  await d.phone.answer(last.id, { action: 'undo' });
  assert.deepEqual(rowsOf(d, 'money-transactions'), []);

  await d.waited(15 * DAY);
  await until('it is asked once', () => questions(d).length === 1);
  assert.deepEqual(questions(d), ['Still tracking Runs?']);
  await d.waited(15 * DAY);
  await until('it is put away', () => questions(d).length === 0);
  assert.equal(d.rows('SELECT slug FROM collections WHERE put_away_at IS NOT NULL').length, 1);
  assert.equal(rowsOf(d, 'runs').length, 3, 'its rows stay');
  assert.equal(d.script.seen.length, 1);
});

test('daemon.capture: a choice, a receipt that is put right and a tracker of health, each as the owner meets it', async (t) => {
  const ache: JsonObject = {
    ...{ op: 'define', collection: 'headaches', key: ['day'], private: false },
    fields: [
      { name: 'day', type: 'date' },
      { name: 'strength', type: 'number' },
    ],
  };
  const d = await pictureDaemon(t, [calls('tracker', ache), answers('It is there.')]);
  assert.equal(await d.host.need('capture'), 'ready', d.lines.slice(-8).join(''));
  // The first files are those of the bots.
  assert.equal(await d.host.need('bots'), 'ready');
  const put = (slug: string, text: string): void =>
    d.store.tx((tx) => {
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: `spaces/personal/trackers/${slug}.yaml`, text }],
      });
    });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Make a list for how it is in the evening'), 'succeeded');
  const [made] = d.rows(
    "SELECT json_extract(schema, '$.private') AS few FROM collections WHERE slug = 'headaches'",
  );
  assert.equal(made?.['few'], 1, 'it has no row yet, and it is private');

  put('runs', RUNS);
  put('training', RUNS);
  const open = () => d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  const chooses = async (): Promise<void> => {
    await d.phone.answer(String(open()[0]?.['id']), { option: 'Training' });
    await until(
      'it is carried out',
      () => d.rows("SELECT 1 FROM cursors WHERE account_id LIKE 'capture:message:%'").length === 0,
    );
  };
  assert.equal(await d.ask(thread, 'Ran 5k'), 'succeeded');
  assert.equal(await d.ask(await d.thread(), 'stop tracking training'), 'succeeded');
  await chooses();
  assert.deepEqual(
    [rowsOf(d, 'runs').length, rowsOf(d, 'training').length],
    [0, 1],
    'it is there, and is kept again',
  );

  assert.equal(await d.ask(thread, 'Ran 6k'), 'succeeded');
  put('training', RUNS.replace('ran|run|jogged', 'swam'));
  await chooses();
  assert.equal(rowsOf(d, 'training').length, 1);
  assert.match(d.replies().at(-1) ?? '', /I wrote nothing down/);

  const day = String((JSON.parse(String(rowsOf(d, 'training')[0]?.['data'])) as { date: string }).date);
  const text = `Café Morgenrot\n${day}\nSumme EUR 11,20\nKartenzahlung`;
  await d.shows(thread, 'Log this receipt', { ...d.eyes.picture({ text }), name: 'IMG_0001.HEIC' });
  assert.equal(await d.ask(thread, 'no, 12.20'), 'succeeded');
  assert.equal(lines(d).at(-1), 'Paid: 12.20 EUR, Café Morgenrot, today. It was 11.20 EUR.');
  const marks = d.rows(
    `SELECT json_extract(labels, '$.untrusted') AS outside FROM cards
     WHERE kind = 'notice' AND json_extract(body, '$.code') = 'tracker_entry' ORDER BY rowid DESC LIMIT 2`,
  );
  assert.deepEqual(
    marks.map((m) => m['outside']),
    [1, 1],
    'the shop is the word of whoever printed it',
  );
});
