import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json, MessageBlock, NoticeCard } from '@xinu/proto';
import { captureModule } from '../../src/capture/module.ts';
import { textOf } from '../../src/trackers/types.ts';
import { calls } from '../documents/support/talk.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { FIRST } from './support/lab.ts';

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

/** A photo of the owner with these words on it, sent from the phone. */
async function sendsPhoto(d: WholeDaemon, threadId: string): Promise<string> {
  const bytes = new TextEncoder().encode('the pixels of a receipt');
  const kept = await d.phone.raw('POST', '/blobs', bytes, {
    headers: { 'content-type': 'application/octet-stream' },
  });
  const { sha256: blob } = kept.body as { sha256: string };
  const photo: MessageBlock = {
    ...{ type: 'attachment', blob, name: 'a.jpg', mediaType: 'image/jpeg', size: bytes.length },
    inputKind: 'attached',
  };
  const body = { blocks: [photo] as unknown as Json };
  const { runId } = await d.phone.change('POST', `/threads/${threadId}/messages`, body);
  return d.settled(textOf(runId));
}

test('daemon.capture: "Ran 5k" three times, a receipt, "no, 6" and weeks of silence, with one request to a model in all', async (t) => {
  let day = '';
  const d = await wholeDaemon(t, [calls('tracker', FIRST)], {
    swap: (m) =>
      m.name === 'capture'
        ? captureModule({
            eyes: () => ({
              note: () =>
                Promise.resolve({
                  ...{ careful: true, confidence: 95, hides: [] },
                  text: `Café Morgenrot\n${day}\nSumme EUR 11,20\nKartenzahlung`,
                }),
            }),
          })
        : m,
  });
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

  assert.equal(await sendsPhoto(d, thread), 'succeeded');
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
