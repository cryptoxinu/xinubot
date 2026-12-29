import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import type { Tool, ToolContext } from '../../src/tools/types.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { BEHIND, cards, lines, says, second, twoModels } from '../support/two-models.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

/** The turn in which the bot puts up the card. */
const shows = (...wishes: string[]): Turn => ({
  events: [
    ...wishes.map((wish) => ({ tool_call: { name: 'send_card', args: { op: 'model', wish } } })),
    { stop: 'tool_calls' as const },
  ],
});
const picker = (d: WholeDaemon, id: string) => cards(d, 'model_picker', id);
const open = (d: WholeDaemon, id: string) => picker(d, id).filter((c) => c.state === 'open');
const choices = (d: WholeDaemon) => d.rows('SELECT scope_kind, choice FROM model_choices');
/** What the bot was told of its calls in the request after them. */
const told = (d: WholeDaemon): string => d.server.calls().at(-1)?.body ?? '';
const tool = (d: WholeDaemon): Tool =>
  d.host
    .port('toolRegistry')
    .all()
    .find((x) => x.name === 'send_card') ?? assert.fail();

test('for_bots: a wish that reaches the bot becomes the card, marked, and only the tap changes anything', async (t) => {
  const d = await twoModels(t, [
    says('fake', 'Which door shall it be?'),
    shows('switch to second for everyone'),
    says('fake', 'Choose it on the card.'),
    says('fake', 'Fine.'),
  ]);
  const id = await d.thread();
  await d.ask(id, 'Paint a door');
  await d.ask(id, 'Switch to second for everyone');
  const [card] = open(d, id);
  assert.equal(card?.body['title'], 'Which model should everyone use?');
  assert.deepEqual([card.body['wish'], card.body['actions']], [second, ['automatic', 'set']]);
  assert.equal((card.body['options'] as unknown[]).length, 2);
  // Code has written all of it. The app shows none that says it is a bot's.
  assert.equal(d.rows('SELECT created_by FROM cards WHERE id = ?', card.id)[0]?.['created_by'], 'engine');
  assert.match(told(d), /Nothing has changed yet/);
  assert.deepEqual([choices(d), lines(d, id)], [[], []]);
  // The bot has put up this card, so a word that may be meant for the bot is no answer to it.
  await d.ask(id, 'Yes');
  assert.deepEqual(choices(d), []);
  await d.phone.answer(card.id, { action: 'set', ref: second });
  assert.deepEqual(choices(d), [], 'first it is shown what changes');
  await d.phone.answer(card.id, { action: 'change_for_everyone' });
  assert.equal(choices(d)[0]?.['scope_kind'], 'everyone');
  d.script.check();
});

test('for_bots: while a run waits for an answer the sentence goes to it, and it can still help', async (t) => {
  const asks: Turn = {
    events: [
      { tool_call: { name: 'ask_owner', args: { op: 'ask', prompt: 'Which door?' } } },
      { stop: 'tool_calls' },
    ],
  };
  const d = await twoModels(t, [
    asks,
    shows('use the other model for everyone'),
    says('fake', 'On the card.'),
  ]);
  const id = await d.thread();
  assert.equal(await d.ask(id, 'Paint a door'), 'needs_owner');
  const { runId } = await d.phone.send(id, 'Use the other model for everyone');
  assert.equal(await d.settled(runId as string, 'needs_owner'), 'succeeded');
  assert.deepEqual(
    open(d, id).map((c) => [c.body['scope'], c.body['wish']]),
    [['everyone', second]],
  );
  assert.deepEqual(choices(d), []);
  d.script.check();
});

test('for_bots: a talk has one open card, the one of the last wish', async (t) => {
  const d = await twoModels(t, [
    shows('use second', 'use second for this bot'),
    says('fake'),
    shows('change the model'),
    says('fake'),
  ]);
  const [id, other] = [await d.thread(), await d.thread()];
  await d.ask(id, 'I think I want second, for you');
  assert.deepEqual(
    picker(d, id).map((c) => [c.state, c.body['scope']]),
    [
      ['superseded', 'thread'],
      ['open', 'bot'],
    ],
  );
  await d.ask(other, 'Change the model');
  await d.ask(id, 'Or let me see what there is');
  assert.deepEqual(
    open(d, id).map((c) => [c.body['scope'], c.body['wish']]),
    [['thread', undefined]],
  );
  assert.equal(open(d, other).length, 1, 'the card of another talk stays');
  await d.phone.answer(open(d, id)[0]?.id ?? '', { action: 'set', ref: second });
  assert.deepEqual(lines(d, id), ['This talk uses second from now on.']);
  d.script.check();
});

test('for_bots: a name that nothing has, or no other model, is said to the bot', async (t) => {
  const d = await twoModels(t, [shows('use quark for everyone'), says('fake')]);
  const id = await d.thread();
  await d.ask(id, 'I want quark for everyone, you know');
  assert.match(told(d), /no model of this name/);
  assert.equal(open(d, id)[0]?.body['wish'], undefined);
  const alone = await twoModels(t, [shows('use the other model'), says('fake')], []);
  const there = await alone.thread();
  await alone.ask(there, 'I want the other model, you know');
  assert.match(told(alone), /no other model/);
  assert.deepEqual(picker(alone, there), []);
});

test('for_bots: with input from outside in the talk the owner still gets the card, and only their tap changes anything (R-709)', async (t) => {
  const d = await twoModels(t, [says('fake'), shows('use second for everyone'), says('fake')], [BEHIND]);
  const id = await d.thread();
  await d.ask(id, 'Hello');
  const from = { spaces: [], private: false, untrusted: true, privateSources: [] };
  d.store.tx((tx) => d.host.port('labels').add(tx, id, from, ''));
  await d.ask(id, 'I want second for everyone, you know');
  const [card, ...more] = open(d, id);
  assert.deepEqual([card?.body['scope'], more], ['everyone', []]);
  assert.deepEqual(choices(d), [], 'the call by itself changes nothing');
  await d.phone.answer(card?.id ?? '', { action: 'set', ref: second });
  await d.phone.answer(card?.id ?? '', { action: 'change_for_everyone' });
  assert.equal(choices(d)[0]?.['scope_kind'], 'everyone');
  d.script.check();
});

test('for_bots: only in a run that the owner began and watches', async (t) => {
  const d = await twoModels(t, [says('fake'), says('fake')]);
  const [id, other] = [await d.thread(), await d.thread()];
  await d.ask(id, 'Hello');
  await d.ask(other, 'Hello');
  const [run, above] = [id, other].map((x) =>
    String(d.rows('SELECT id FROM runs WHERE thread_id = ?', x)[0]?.['id']),
  );
  const shown: JsonObject[] = [];
  const call = (): Promise<unknown> =>
    Promise.try(() =>
      tool(d).run('model', { op: 'model', wish: 'use second' }, {
        ...{ runId: run, threadId: id, bot: 'xinu', space: 'personal', clock: d.host.clock },
        cards: { create: (_: string, body: JsonObject) => String(shown.push(body)), update: () => {} },
      } as unknown as ToolContext),
    );
  for (const [set, back] of [
    ["source = 'automation'", "source = 'owner'"],
    ['attended = 0', 'attended = 1'],
    [`parent_id = '${above}'`, 'parent_id = NULL'],
  ]) {
    d.store.tx((tx) => tx.prepare(`UPDATE runs SET ${set} WHERE id = ?`).run([run ?? '']));
    await assert.rejects(call(), { code: 'policy_blocked' }, set);
    d.store.tx((tx) => tx.prepare(`UPDATE runs SET ${back} WHERE id = ?`).run([run ?? '']));
  }
  assert.deepEqual(shown, []);
  await call();
  assert.equal(shown.length, 1);
});

test('for_bots: it takes less than 60 tokens of a request', async (t: TestContext) => {
  const d = await twoModels(t, []);
  const all = tool(d);
  assert.equal(all.operations['model']?.effect, 'internal_write');
  const before = Object.fromEntries(Object.entries(all.operations).filter(([op]) => op !== 'model'));
  const cost = toolTokens([modelSchema(all)]) - toolTokens([modelSchema({ ...all, operations: before })]);
  console.log(`send_card.model: ${cost} tokens`);
  assert.ok(cost < 60, `${cost}`);
});
