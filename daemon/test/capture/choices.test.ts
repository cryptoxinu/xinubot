import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type CaptureLab, RUNS, captureLab, today } from './support/lab.ts';

const MINUTE = 60_000;
const RESTING = 'SELECT count(*) AS n FROM collections WHERE put_away_at IS NOT NULL';
const WAITING = "SELECT count(*) AS n FROM cursors WHERE account_id LIKE 'capture:message:%'";
const NOT_WRITTEN = 'I could not write that down. Say it once more, please.';
const PLANTS = `
fields:
  - { name: what, type: text }
  - { name: size, type: number }
key: [what]
writers: [primary]
capture:
  - { words: ['{what}', 'measures', '{size}'], slots: [{ field: what, type: text }, { field: size, type: number }] }
`;
const lastSaid = (x: CaptureLab, thread: string): string[] =>
  x.store
    .readTx((r) =>
      r.prepare("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'bot' ORDER BY n").all([thread]),
    )
    .flatMap((m) => (JSON.parse(String(m['blocks'])) as { text: string }[]).map((b) => b.text))
    .slice(1);

test('capture.chosen: one that was put away is kept again also when its row changes, or says the same already', async (t) => {
  for (const [size, lines] of [
    [25, []],
    [20, ['What stands there already is as new as that, so I wrote nothing down.']],
  ] as const) {
    const x = await captureLab(t);
    x.tracker('plants', PLANTS);
    assert.equal(await x.hears(x.chat(), 'the fern measures 20'), 0);
    x.tracker('garden', PLANTS);
    const thread = x.chat();
    assert.equal(await x.hears(thread, `the fern measures ${size}`), 0);
    assert.equal(await x.hears(x.chat(), 'stop tracking plants'), 0);
    assert.equal(x.count(RESTING), 1);
    await x.picks('Plants');
    assert.deepEqual(
      x.records('plants').map((r) => r.data),
      [{ what: 'fern', size }],
    );
    assert.equal(x.count(RESTING), 0, `${size}`);
    assert.deepEqual(lastSaid(x, thread), lines);
  }
});

/** "Ran 5k" fits two trackers, the owner has chosen one, and nothing can be written there. */
async function chosenInVain(t: TestContext) {
  const x = await captureLab(t);
  x.tracker('runs', RUNS);
  x.tracker('training', RUNS);
  const thread = x.chat();
  await x.hears(thread, 'ran 5k');
  const write = t.mock.method(x.port('trackers'), 'writeRecord', () => {
    throw new Error('the disk is full');
  });
  await x.picks('Training');
  assert.equal(write.mock.callCount(), 1);
  assert.deepEqual([x.records('training').length, x.count(WAITING), lastSaid(x, thread)], [0, 1, []]);
  return { x, thread, write };
}

test('capture.retry: a choice that could not be written is tried again by itself, and written once when it can be', async (t) => {
  const { x, thread, write } = await chosenInVain(t);
  const day = today(x);
  write.mock.restore();
  await x.wait(2 * MINUTE);
  assert.deepEqual(x.data('training'), [{ date: day, distance: 5 }]);
  await x.wait(10 * MINUTE);
  assert.deepEqual([x.data('training').length, x.data('runs').length, x.count(WAITING)], [1, 0, 0]);
  assert.deepEqual(lastSaid(x, thread), []);
});

test('capture.retry: it outlives a stop of the daemon', async (t) => {
  const { x } = await chosenInVain(t);
  await x.crash();
  assert.equal(await x.h.need('capture'), 'ready');
  await x.wait(2 * MINUTE);
  assert.deepEqual([x.data('training').length, x.count(WAITING)], [1, 0]);
});

test('capture.retry: after the last try one line says it, and nothing waits any more', async (t) => {
  const { x, thread, write } = await chosenInVain(t);
  const tries: number[] = [];
  for (const n of [1, 5, 15, 60]) {
    assert.deepEqual(lastSaid(x, thread), []);
    await x.wait((n + 1) * MINUTE);
    tries.push(write.mock.callCount());
  }
  assert.deepEqual(tries, [2, 3, 4, 5]);
  assert.deepEqual([lastSaid(x, thread), x.count(WAITING)], [[NOT_WRITTEN], 0]);
  await x.wait(120 * MINUTE);
  assert.equal(write.mock.callCount(), 5);
});
