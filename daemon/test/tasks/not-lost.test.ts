import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { markTaught } from '../../src/tasks/teach/taught.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { until } from '../support/model-lab.ts';
import { decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const place = (label: string): JsonObject => ({ label, name: null, site: null });
const writes = (said: string): JsonObject =>
  said.includes('meal')
    ? proposal({ title: 'Meal plan', when: 'Whenever I ask for a meal plan', sources: [place('Ladle')] })
    : proposal({ title: 'Trip', when: 'Whenever I ask for a trip', sources: [place('Kestrel')] });
const TRIP = 'Whenever I ask for a trip, check Kestrel.';
const MEAL = 'Whenever I ask for a meal plan, check Ladle.';

test('a bot with 40 skills says that it could not keep a task, and keeps the next one once there is room', async (t) => {
  const d = await teachDay(t, { writes, chat: decidesBy(() => ({ as: 'task' })) });
  await d.host.need('bots');
  const home = d.host.port('homeRepo');
  const actor = { kind: 'owner', deviceId: d.phone.id } as const;
  const path = (n: number): string => `bots/primary/skills/filler-${n}/SKILL.md`;
  await home.commit({
    ...{ verb: 'edit', actor, origin: 'owner' },
    files: Array.from({ length: 40 }, (_, n) => ({
      path: path(n),
      text: `---\nname: filler-${n}\ndescription: Folds paper number ${n}\n---\n\nFold it.\n`,
    })),
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, TRIP), 'succeeded', d.lines.slice(-6).join(''));
  assert.equal(
    d.said(thread).text,
    'I could not keep that: this bot has 40 skills already. Forget one that you no longer need first.',
  );
  assert.equal(d.task('trip'), null);
  // The talk goes on, and nothing of it waits any more.
  assert.deepEqual(
    d.rows('SELECT state FROM taught').map((x) => x['state']),
    ['left'],
  );
  await home.commit({ verb: 'edit', actor, origin: 'owner', files: [{ path: path(0), text: null }] });
  assert.equal(await d.ask(thread, MEAL), 'succeeded');
  assert.match(d.said(thread).text, /^Learnt as \*\*Meal plan\*\*/);
});

test('what a stop left open is worked after the next start: what is too long is said, and the one behind it is written up', async (t) => {
  // This model never says that something teaches, so both stay open for whoever comes after the turn.
  const d = await teachDay(t, { writes, chat: decidesBy(() => null) });
  const thread = await d.thread();
  await d.ask(thread, TRIP);
  const long = `Never take ${'one with an early start, '.repeat(107)}or a late one.`;
  assert.ok(long.length > 2_500);
  await d.ask(thread, long);
  await d.ask(thread, 'I would like it if you kept to this: for a meal plan, check Ladle.');
  assert.deepEqual([d.task('trip')?.rules.length, d.task('meal-plan')], [0, null]);
  const said = d.rows("SELECT id, blocks FROM messages WHERE role = 'owner' ORDER BY n");
  const [, second, third] = said.map((m) => ({
    id: String(m['id']),
    words: (JSON.parse(String(m['blocks'])) as { text: string }[])[0]?.text ?? '',
  }));
  d.store.tx((tx) => {
    const row = { start: 0, state: 'open' as const };
    const task = d.task('trip')?.id ?? null;
    markTaught(
      tx,
      { ...row, messageId: second?.id ?? '', end: long.length, home: 'task_rule', task },
      d.host.clock.now() - 1,
    );
    const { id = '', words = '' } = third ?? {};
    markTaught(tx, { ...row, messageId: id, end: words.length, home: 'task' }, d.host.clock.now());
  });
  await d.stop();

  const after = await teachDay(t, { root: d.root, writes });
  // It has begun to work when what was left open is done.
  await after.host.need('tasks');
  assert.ok(after.task('meal-plan') !== null, after.lines.slice(-6).join(''));
  const told = after
    .rows("SELECT blocks FROM messages WHERE role = 'bot' ORDER BY n DESC LIMIT 2")
    .map((m) => String(m['blocks']));
  assert.match(told[1] ?? '', /I could not keep that: it is too long\. Say it in fewer words\./);
  assert.match(told[0] ?? '', /Learnt as \*\*Meal plan\*\*/);
  // The run has ended long ago, and the model is asked to write it up all the same.
  // "I would like it if you kept to this" stood nowhere in what it made of it, so that is handed back to it once.
  const [first = '', ...more] = after
    .writers()
    .map((seen) => seen.blocks.map((b) => b.text ?? b.body).join('\n'));
  assert.doesNotMatch(first, /<missed>/);
  assert.equal(more.length, 1);
  assert.match(more[0] ?? '', /<missed>[^]*I would like it if you kept to this/);
  assert.equal(after.task('trip')?.rules.length, 0);
  assert.deepEqual(after.rows("SELECT 1 FROM taught WHERE state = 'open'"), []);
});

test('a question beside a teaching is answered, also when the first answer of the model is empty', async (t) => {
  let empty = true;
  const answers = decidesBy(
    (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
    () => says('Porto is dry.'),
  );
  const d = await teachDay(t, {
    writes,
    chat: (seen) => {
      if (empty) {
        empty = false;
        return says('');
      }
      // Once the teaching is written, what is left is the question.
      return seen.blocks.at(-1)?.body.includes('tool_result') === true
        ? says('Porto is dry.')
        : answers(seen);
    },
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, `${TRIP} How is the weather in Porto?`), 'succeeded');
  assert.equal(d.said(thread).text, 'Porto is dry.');
  // The empty one, the one that says what teaches, and the one that answers.
  assert.equal(d.chats().length, 3);
  assert.ok(d.task('trip') !== null);
});

test('two tasks in one message are written up at the same time, so that the answer is in time', async (t) => {
  const modelClock = new FakeClock();
  const slow = (said: string) => ({
    events: [{ stall_ms: 1000 }, { text: JSON.stringify(writes(said)) }, { stop: 'end' as const }],
  });
  const d = await teachDay(t, { writes: slow, modelClock });
  const thread = await d.thread();
  const { runId } = await d.phone.send(thread, `${TRIP} ${MEAL}`);
  // The first of them still waits when the second is asked.
  await until('both are asked', () => d.writers().length === 2);
  assert.deepEqual([d.task('trip'), d.task('meal-plan')], [null, null]);
  await modelClock.advance(1000);
  assert.equal(await d.settled(runId as string), 'succeeded', d.lines.slice(-6).join(''));
  assert.ok(d.task('trip') !== null && d.task('meal-plan') !== null);
  assert.equal(d.said(thread).receipts.length, 2);
  assert.equal(d.chats().length, 0);
});
