import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Missed, returnWords } from '../../src/host/restart.ts';
import { hostState } from '../../src/host/state.ts';
import { until } from '../support/model-lab.ts';
import { BOOTED, HOUR, MINUTE, goOn, notices, passes, returns, tail } from '../support/restart-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

const bot = () => says('Hello.');
const cards = (d: WholeDaemon): string[] => notices(d, 'host_restart').map((c) => c.text);
const isTold = (d: WholeDaemon): boolean | undefined =>
  d.host.store.readTx((r) => hostState(r, 'returned'))?.isTold;
/** The first look at what was missed has been, so that only a talk or a pause can still hold the card back. */
const isLookedAt = (d: WholeDaemon): boolean =>
  d.host.store.readTx((r) => hostState(r, 'returned'))?.since !== undefined;
const NONE: Missed = { done: 0, nothing: 0, failed: 0, atWork: 0, left: 0, unread: 0, unsure: 0 };

test('host_returns.words: each outcome is counted apart, and what nobody knows is said to be unknown', () => {
  const back = { from: 0, until: 20 * MINUTE, boot: 10 * MINUTE, isPlanned: true };
  const say = (m: Partial<Missed>, isKnown = true): string =>
    returnWords(back, { ...NONE, ...m }, 'UTC', isKnown).replace(/^.+minutes\. /, '');
  assert.equal(say({}), 'Nothing was due in that time. Nothing was sent twice.');
  assert.equal(
    say({ done: 2, nothing: 1, failed: 1, left: 3 }),
    '7 automations were due in that time. 2 were made up for. 1 had nothing to do. 1 failed. 3 were left out. Nothing was sent twice.',
  );
  assert.match(say({ failed: 1 }), /^1 automation was due in that time\. 1 failed\. /);
  assert.match(say({ atWork: 1, unread: 2 }), /1 is still at work\. 2 have not begun yet\./);
  assert.match(say({}, false), /^What was due in that time is not known\./);
});

/** Rows as the scheduler leaves them, due while the Mac was away. */
function wasDue(d: WholeDaemon, states: readonly string[]): void {
  d.store.tx((t) =>
    states.forEach((state, i) =>
      t
        .prepare(
          `INSERT INTO occurrences (id, bot, automation, trigger_key, due_at, state, created_at)
           VALUES (?, 'primary', ?, 'k', ?, ?, ?)`,
        )
        .run([
          `occ_${String(i).padStart(26, '0')}`,
          `a-${i}`,
          ...[Date.now() + 10 * MINUTE, state, Date.now()],
        ]),
    ),
  );
}

test('daemon.host_returns: a reminder that was missed is made up for, and the card counts what really became of each', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  await old.thread();
  await old.phone.change('POST', '/reminders', { bot: 'primary', text: 'Water the plants', at: '10m' });
  wasDue(old, ['failed', 'nothing_to_do', 'gated_out']);
  const d = await returns(t, old, bot, { awayMs: 30 * MINUTE, restarted: true });
  await passes(d, 'the card', () => cards(d).length > 0);
  assert.match(
    cards(d)[0] ?? '',
    /4 automations were due in that time\. 1 was made up for\. 1 had nothing to do\. 1 failed\. 1 was left out\./,
    tail(d),
  );
  const [reminder] = d.rows("SELECT state FROM occurrences WHERE automation GLOB 'r-*'");
  assert.equal(reminder?.['state'], 'done');
});

test('daemon.host_returns: while the owner has paused it the card waits, and it is told once afterwards', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  await old.thread();
  await old.phone.change('POST', '/reminders', { bot: 'primary', text: 'Water the plants', at: '10m' });
  await old.phone.change('POST', '/pause', {});
  const d = await returns(t, old, bot, { awayMs: 30 * MINUTE, restarted: true });
  for (let i = 0; i < 6; i++) await d.waited(MINUTE);
  assert.deepEqual([cards(d), isTold(d)], [[], false], 'nothing was made up for yet');
  assert.deepEqual(await goOn(d), { paused: false });
  await passes(d, 'the card', () => cards(d).length > 0);
  assert.match(cards(d)[0] ?? '', /1 automation was due in that time\. 1 was made up for\./);
  await d.waited(HOUR);
  assert.deepEqual([cards(d).length, isTold(d)], [1, true]);
});

test('daemon.host_returns: it counts as told only when there is a card', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  const d = await returns(t, old, bot, { awayMs: 20 * MINUTE, restarted: true });
  for (let i = 0; i < 4; i++) await d.waited(MINUTE);
  assert.deepEqual([cards(d), isTold(d)], [[], false], 'there is no talk that could hold it');
  await d.thread();
  await passes(d, 'the card', () => cards(d).length > 0);
  await until('it is told', () => isTold(d) === true);
});

test('daemon.host_returns: a pause of the owner that comes after the start holds the card back as well', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  const d = await returns(t, old, bot, { awayMs: 20 * MINUTE, restarted: true });
  await passes(d, 'the first look', () => isLookedAt(d));
  await d.phone.change('POST', '/pause', {});
  // Now there is a talk that could hold it.
  await d.thread();
  for (let i = 0; i < 4; i++) await d.waited(MINUTE);
  assert.deepEqual([cards(d), isTold(d)], [[], false]);
  assert.deepEqual(await goOn(d), { paused: false });
  await passes(d, 'the card', () => cards(d).length > 0);
});

test('daemon.host_returns: without the scheduler nobody says that nothing was due', async (t) => {
  const old = await wholeDaemon(t, bot, BOOTED);
  await old.thread();
  const d = await returns(t, old, bot, { awayMs: 20 * MINUTE, restarted: true, broken: 'scheduler' });
  await passes(d, 'the card', () => cards(d).length > 0);
  assert.match(cards(d)[0] ?? '', /What was due in that time is not known\./);
});
