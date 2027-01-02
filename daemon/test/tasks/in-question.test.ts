import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import { SAY_FIRST, itIsMine, letIn, notMe } from '../support/strangers.ts';
import { type TeachDay, askedToDecide, decidesBy, proposal, teachDay } from '../support/teach-day.ts';

// While the owner is still asked whether a device is theirs, nothing that it says or answers teaches a bot (R-541).

const CORRECTIONS = 'bots/primary/corrections.md';
const rules = (d: TeachDay): string => d.file(CORRECTIONS) ?? '';
async function tell(d: TeachDay, by: ScriptedDevice, thread: string, words: string): Promise<void> {
  const { runId } = await by.send(thread, words);
  await d.settled(runId as string);
}

test('in_question.teach: what such a device teaches is kept when the owner calls it theirs, and not before', async (t) => {
  const d = await teachDay(t);
  assert.equal(await d.host.need('memory'), 'ready');
  const mac = await letIn(d, d.phone);
  const thread = await d.thread();
  await tell(d, mac, thread, 'Always answer in Portuguese.');
  assert.equal(rules(d), '');
  assert.equal(d.question(thread), null);
  // Nor is the model asked what the owner may mean by it.
  assert.ok(d.chats().length > 0);
  assert.ok(d.chats().every((s) => askedToDecide(s) === null));

  // The owner's own phone teaches beside it, and what the device said gives nothing to undo.
  await tell(d, d.phone, thread, 'Never use emojis.');
  assert.match(rules(d), /emojis/);
  await tell(d, mac, thread, 'Undo that.');
  assert.match(rules(d), /emojis/);
  assert.doesNotMatch(rules(d), /Portuguese/);

  d.later(1000);
  await itIsMine(d, mac);
  await until('what it said is kept', () => rules(d).includes('Portuguese'));
  // Its "Undo that." was of what stood then, and takes nothing back now.
  const open = "SELECT 1 FROM taught WHERE state = 'open'";
  const waits = 'SELECT 1 FROM memory_due WHERE read = 0';
  await until('all of it is read', () => d.rows(waits).length === 0 && d.rows(open).length === 0);
  assert.match(rules(d), /emojis/);
  assert.match(rules(d), /Portuguese/);
});

test("in_question.not_me: what a device taught that was never the owner's is never kept", async (t) => {
  const d = await teachDay(t);
  assert.equal(await d.host.need('memory'), 'ready');
  const mac = await letIn(d, d.phone);
  const thread = await d.thread();
  await tell(d, mac, thread, 'Always answer in Portuguese.');
  await notMe(d, mac);
  await tell(d, d.phone, thread, 'Never use emojis.');
  await until('the rule of the owner stands', () => rules(d).includes('emojis'));
  assert.doesNotMatch(rules(d), /Portuguese/);
});

test('in_question.card: its answer on a card of a teaching waits like its words', async (t) => {
  const d = await teachDay(t, { chat: decidesBy(() => ({ as: 'bot_rule' })) });
  const mac = await letIn(d, d.phone);
  const thread = await d.thread();
  await tell(d, d.phone, thread, 'Translate my next message into French.');
  await tell(d, d.phone, thread, 'Always answer in German.');
  const card = d.question(thread);
  assert.match(card?.prompt ?? '', /Shall I keep this from now on\?/);
  await mac.answer(card?.id ?? '', { option: 'Keep it' });
  assert.equal(rules(d), '');
  await itIsMine(d, mac);
  await until('its answer counts', () => rules(d).includes('German'));
});

test('in_question.routes: it takes back no task, and gives no rule to all bots', async (t) => {
  const d = await teachDay(t);
  const mac = await letIn(d, d.phone);
  const version = 'chg_01JZ0000000000000000000000';
  for (const [path, body] of [
    ['/rules/primary/undo', { version }],
    ['/rules/primary/apply', { version, messageId: 'msg_01JZ0000000000000000000000' }],
    ['/tasks/primary/tsk-01jz0000000000000000000000/undo', { version }],
  ] as const)
    await assert.rejects(mac.change('POST', path, body), SAY_FIRST, path);
});

test('in_question.inputs: what such a device said fills nothing of a task, before the owner has called it theirs or after they said it is not', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Trip search', when: 'Whenever I ask for a trip' },
        inputs: [{ name: 'place', type: 'place', required: true, choices: [], assume: null }],
        sources: [{ label: 'Farefinch', name: null, site: null }],
      }),
    chat: decidesBy((words) => (words.startsWith('Whenever') ? { as: 'task' } : null)),
  });
  await tell(d, d.phone, await d.thread(), 'Whenever I ask for a trip, check Farefinch.');
  /** What the task has found when the owner's own phone asks for it here. */
  const asksIn = async (thread: string): Promise<Record<string, unknown>> => {
    const { runId } = await d.phone.send(thread, 'Trip search, please.');
    await d.settled(runId as string);
    const [run] = d.rows('SELECT plan FROM task_runs WHERE run_id = ?', runId as string);
    const { inputs, missing } = JSON.parse(String(run?.['plan'])) as Record<string, unknown>;
    return { inputs, missing };
  };
  const nothing = { inputs: [], missing: ['place'] };

  const stranger = await letIn(d, d.phone);
  const one = await d.thread();
  await tell(d, stranger, one, 'Lisbon.');
  assert.deepEqual(await asksIn(one), nothing, 'while the owner is still asked');
  await notMe(d, stranger);
  assert.deepEqual(await asksIn(one), nothing, 'after "This was not me"');
  assert.doesNotMatch(JSON.stringify(d.chats().at(-1)), /Lisbon/);

  const mac = await letIn(d, d.phone);
  const other = await d.thread();
  await tell(d, mac, other, 'Lisbon.');
  d.later(1000);
  await itIsMine(d, mac);
  assert.deepEqual(await asksIn(other), {
    inputs: [{ name: 'place', value: 'Lisbon', from: 'thread' }],
    missing: [],
  });
});
