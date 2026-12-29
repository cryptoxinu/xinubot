import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NoticeCard } from '@xinu/proto';
import { limitNow } from '../../src/policy/signed-items.ts';
import { plays, says, uses } from '../kept/talk.ts';
import { ASKS_CHECKPOINT, checkpoint } from '../support/checkpoints.ts';
import { until } from '../support/engine-start.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { notMe, told, withPaired } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

// The limit of long work through the whole daemon: signed on a phone, said in the talk, and signed by a device that was
// never the owner's (L87, rules 5 and 15).

const TASK = 'Add up the costs of the trip.';
const LESS = 'Take up to 2 dollars.';
/** The same call three times in a row ends a leg, and the work waits for a word. */
const TRIES = uses('house', { op: 'rule' });
const STUCK = [TRIES, TRIES, TRIES, says('There is nothing to add up.')];
const talk = plays({
  [ASKS_CHECKPOINT]: [says(checkpoint('The costs are not read.', 'open the file'))],
  [TASK]: STUCK,
  [LESS]: STUCK,
});

const cardOf = (d: WholeDaemon, run: string): { id: string; body: NoticeCard } | undefined => {
  const [row] = d.rows(
    "SELECT id, body FROM cards WHERE run_id = ? AND state = 'open' AND kind = 'notice'",
    run,
  );
  return row === undefined
    ? undefined
    : { id: String(row['id']), body: JSON.parse(String(row['body'])) as NoticeCard };
};
const signs = (by: ScriptedDevice, runId: string, ceilingMicro: number, card?: string) =>
  by.change('POST', '/limits/raise', {
    authority: by.own({ kind: 'limit', limit: 'run', runId, ceilingMicro }) as unknown as string,
    ...(card === undefined ? {} : { card }),
  });

test('raised.one_tap: a card that names a word and money gets both with one signature', async (t) => {
  const d = await wholeDaemon(t, talk);
  const run = (await d.phone.send(await d.thread(), TASK))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  assert.deepEqual(cardOf(d, run)?.body.actions, ['go_on', 'stop_here']);

  // The owner lets this task have no more than it has cost.
  const [cost] = d.rows('SELECT sum(cost_micro) AS n FROM usage WHERE run_id = ?', run);
  assert.ok(Number(cost?.['n']) > 0, 'the script costs nothing');
  await signs(d.phone, run, Number(cost?.['n']));
  await until('the card says so', () => cardOf(d, run)?.body.raise !== undefined);
  const { id = '', body } = cardOf(d, run) ?? {};
  assert.deepEqual(body?.actions, ['raise', 'stop_here']);
  assert.match(body?.text ?? '', /“Raise” gives it the money and lets it try again\.$/);

  await signs(d.phone, run, body?.raise?.ceilingMicro ?? 0, id);
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', d.lines.slice(-8).join(''));
});

test('raised.not_me: a raise by a stranger over what the owner has said since goes back to that', async (t) => {
  const { d, other, threadId } = await withPaired(t, talk);
  const run = (await d.phone.send(threadId, TASK))['runId'] as string;
  assert.equal(await d.settled(run), 'needs_owner', d.lines.slice(-8).join(''));
  const limit = (): number | null => d.store.readTx((r) => limitNow(r, `run:${run}`));
  await signs(d.phone, run, 9_000_000);
  assert.equal(limit(), 9_000_000);
  await d.phone.send(threadId, LESS);
  await until(
    'the second stretch is over too',
    () =>
      limit() === 2_000_000 &&
      d.rows('SELECT leg FROM run_legs WHERE run_id = ? AND ended_at > 0', run).length === 2,
    60_000,
  );
  assert.equal(await d.settled(run, 'running'), 'needs_owner', d.lines.slice(-8).join(''));

  await signs(other, run, 8_000_000);
  assert.equal(limit(), 8_000_000);
  await notMe(d, other);
  assert.equal(limit(), 2_000_000);
  const text = told(d).join('\n');
  assert.match(text, /^As it was before: .*the limit of one task/m);
  assert.doesNotMatch(text, /Shut until you sign it again/);
});
