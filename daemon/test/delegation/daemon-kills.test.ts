import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { textOf } from '../support/loop-lab.ts';
import { putBot } from '../support/put-bot.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
/** Longer than any test waits. */
const never: Turn = { events: [{ stall_ms: 600_000 }, { stop: 'end' }] };
const SPLIT = { op: 'spawn', title: 'The market', instructions: 'Watch the market.', tools: ['memory'] };

test('the started daemon: killed as a task is taken or as its end is written, it does it once and says so once', async (t) => {
  const isAda = (seen: Seen): boolean => seen.head.some((h) => h.body.includes('Ada compares offers.'));
  const primary = (text: string): Turn => {
    if (text.includes('has given you this part')) return never;
    const at = Math.max(text.lastIndexOf('Give it to Ada'), text.lastIndexOf('Split it'));
    const since = text.slice(at);
    if (since.includes('that you handed on is over')) return says('Ada is done.');
    if (since.includes('tool_result')) return says('It has started.');
    return since.startsWith('Split it')
      ? call('spawn_task', SPLIT)
      : call('task', { op: 'handoff', bot: 'ada', body: 'Compare the offers.' });
  };
  const d = await wholeDaemon(t, (seen) => (isAda(seen) ? says('The second one.') : primary(textOf(seen))));
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready');
  d.store.tx((tx) => {
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada compares offers.\n', at: Date.now() },
    });
  });
  /** The program keeps its database to itself while it lives, so this is what the phone hears of it. */
  const heard = async (what: string, isThere: () => boolean): Promise<void> => {
    const end = performance.now() + 60_000;
    while (!isThere() && performance.now() < end) await d.phone.sync();
    assert.ok(isThere(), what);
  };
  for (const point of ['before_claim', 'after_report']) {
    const doomed = await d.asProcess({ XINU_FAULT: `${point}:1` });
    const thread = await d.thread();
    await d.phone.send(thread, 'Give it to Ada.');
    await doomed.ended;
    const [stood] = d.rows('SELECT state FROM tasks ORDER BY id DESC LIMIT 1');
    assert.equal(
      stood?.['state'],
      point === 'before_claim' ? 'open' : 'claimed',
      'nothing of it is half there',
    );
    const again = await d.asProcess();
    const told = (): number =>
      d.phone
        .applied()
        .filter(
          (e) =>
            e.type === 'message.created' &&
            e.payload.message.threadId === thread &&
            JSON.stringify(e.payload.message.blocks).includes('Ada is done.'),
        ).length;
    await heard(`${point}: the talk hears of it`, () => told() > 0);
    again.child.kill('SIGTERM');
    await again.ended;
    const count = (link: string): number =>
      d.rows(
        `SELECT 1 AS n FROM runs WHERE link = ? AND parent_id IN (SELECT id FROM runs WHERE thread_id = ?)`,
        link,
        thread,
      ).length;
    assert.deepEqual([count('handoff'), told()], [1, 1], point);
    // The talk's own run hears of it itself when it still goes on as the part ends. Else one run is made to say it.
    assert.ok(count('report') <= 1, point);
    assert.equal(d.rows("SELECT id FROM tasks WHERE state <> 'done'").length, 0, point);
  }

  // The talk has ended and its part goes on: "Stop" on the run of the talk ends the part.
  const last = await d.asProcess();
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, 'Split it.');
  assert.equal(await d.settled(runId as string), 'succeeded', last.lines().slice(-10).join('\n'));
  const hasPart = (state: string) => (): boolean => {
    const all = d.phone.applied();
    const of = all.findLast((e) => e.type === 'thread.created' && e.payload.thread.title === 'The market');
    return all.some(
      (e) => e.type === 'run.state' && e.threadId === of?.threadId && e.payload.state === state,
    );
  };
  await heard('the part is at work', hasPart('running'));
  await d.phone.change('POST', `/runs/${runId as string}/cancel`, {});
  await heard('the part has ended', hasPart('cancelled'));
  last.child.kill('SIGTERM');
  await last.ended;
  assert.deepEqual(d.rows("SELECT id FROM reservations WHERE state = 'held'"), []);
  assert.equal(d.rows("SELECT id FROM runs WHERE link = 'result'").length, 0);
});
