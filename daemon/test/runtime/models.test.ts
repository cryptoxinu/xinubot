import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import { modelsInForce } from '../../src/prompt/built-in-sources.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import { until } from '../support/engine-start.ts';
import {
  BACKGROUND,
  type LoopOptions,
  type LoopTest,
  MAIN,
  calls,
  loopLab,
  profileOf,
  says,
  wordsOf,
} from '../support/loop-lab.ts';
import {
  type ScriptEvent,
  type ScriptModel,
  type Turn,
  judgedAs,
} from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const STRONG: ScriptModel = { ...MAIN, model: 'strong' };
const [A, B] = [profileOf('fake', 0), profileOf('fake', 1)];
const main = (profile?: string): ModelRef => ({
  ...{ provider: 'fake', model: 'main' },
  ...(profile === undefined ? {} : { profile }),
});
/** The bot of a test talks with these. */
const talksWith = (primary: ModelRef, ...fallback: ModelRef[]): LoopOptions => ({
  signIns: { fake: 2 },
  extend: () => promptPart('bot', () => Promise.resolve({ model: { primary, fallback } }), ['model']),
});
const reasonOf = (x: LoopTest, run: string): unknown =>
  x.events('run.state').findLast((e) => e['runId'] === run)?.['reason'];
const asked = (x: LoopTest): string[] =>
  x.script.seen.map((s) => (s.key?.includes(A) === true ? 'A' : s.key?.includes(B) === true ? 'B' : '?'));

for (const [name, first] of [
  ['named', main(A)],
  ['the one in use', main()],
] as const)
  test(`model.choice: the model is asked through its healthy sign-in, once, when the first is cooling (${name})`, async (t) => {
    const refused: Turn = { events: [{ error: { code: 'provider_quota' } }] };
    const own = { ...talksWith(first, main(B)), allowances: ['team', 'own'] };
    const x = await loopLab(t, [refused, says('through B')], own);
    const thread = x.thread();
    const one = await x.ask(thread, 'hello');
    assert.equal(x.run(one).state, 'succeeded', x.f.lines.slice(-8).join(''));
    assert.deepEqual(asked(x), ['A', 'B']);
    // A is left alone now, and the next conversation goes to B with one request.
    x.script.add(says('B again'));
    await x.ask(x.thread(), 'and you?');
    x.script.check();
    assert.deepEqual(asked(x), ['A', 'B', 'B']);
    const used = x.store.readTx((r) => r.prepare('SELECT profile FROM usage ORDER BY rowid').all([]));
    assert.deepEqual(
      used.map((u) => u['profile']),
      [A, B, B],
    );
  });

test('model.choice: a limit is not gone around through another sign-in of it, whenever it is reached', async (t) => {
  const quota = { error: { code: 'provider_quota' } } as const;
  const turns: Turn[] = [{ events: [quota] }, { events: [{ text: 'half' }, quota] }];
  for (const refused of turns) {
    const x = await loopLab(t, [refused], talksWith(main(A), main(B)));
    const run = await x.ask(x.thread(), 'hello');
    x.script.check();
    assert.deepEqual(
      [x.run(run).state, reasonOf(x, run)],
      ['needs_owner', 'provider'],
      'it goes on by itself',
    );
    assert.match(x.messages(x.run(run).threadId).at(-1)?.text ?? '', /used up\. This goes on by itself/);
    assert.deepEqual(asked(x), ['A']);
  }
});

// A device keeps a finished block until something takes its place, and here nothing would before the owner has answered.
test('switch.any_step: no device keeps half an answer when the next try only calls a tool and waits', async (t) => {
  const desk = fakeTool('desk', { keep: { effect: 'internal_write' } });
  const half: Turn = { events: [{ text: 'The first part.' }, { text: 'And the sec' }, { cut: true }] };
  const x = await loopLab(t, [half, calls({ name: 'desk', args: { op: 'keep', text: 'hello' } })], {
    ...talksWith(main(A), main(B)),
    tools: [desk],
  });
  const thread = x.thread();
  const run = await x.ask(thread, 'keep it');
  assert.equal(x.run(run).state, 'needs_owner', x.f.lines.slice(-8).join(''));
  const live = [...new Set(x.deltas.map((d) => d.messageId))];
  assert.equal(live.length, 1, 'it was read while it came');
  assert.deepEqual(x.restarted, live, 'the live words are taken back');
  assert.deepEqual(x.events('message.block'), [], 'no block was told as finished');

  x.script.add(says('I have kept it.'));
  x.approve(String(x.store.readTx((r) => r.prepare('SELECT id FROM actions').get([]))?.['id']));
  await until('it goes on', () => x.run(run).state === 'succeeded');
  await x.settled(run);
  assert.deepEqual(
    x.events('message.block').map((e) => e['block']),
    [{ type: 'text', text: 'I have kept it.' }],
  );
  assert.equal(x.messages(thread).at(-1)?.text, 'I have kept it.');
});

test('switch.any_step: an answer that breaks off is made again through the other sign-in of the same model', async (t) => {
  const broken: Turn = { events: [{ think: 'so' }, { text: 'half an ans' }, { cut: true }] };
  for (const first of [main(A), main()]) {
    const x = await loopLab(t, [broken, says('whole')], talksWith(first, main(B)));
    const thread = x.thread();
    const run = await x.ask(thread, 'hello');
    x.script.check();
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    assert.deepEqual(asked(x), ['A', 'B']);
    assert.deepEqual(
      x.messages(thread).map((m) => m.text),
      ['hello', 'whole'],
    );
  }
});

test('switch.any_step: every sign-in that breaks off is asked again once only where it cost nothing, and then the run ends', async (t) => {
  const half: Turn = { events: [{ text: 'half' }, { cut: true }] };
  const none: Turn = { events: [{ cut: true }] };
  for (const [turns, isFree, order] of [
    [[half, half, half, half], true, ['A', 'B', 'A', 'B']],
    [[half, half], false, ['A', 'B']],
    // The first broke before a word, and the second in the middle of its answer: the first may be billed all the same.
    [[none, half], false, ['A', 'B']],
  ] as [Turn[], boolean, string[]][]) {
    const x = await loopLab(t, turns, talksWith(main(), main(A), main(B)));
    if (isFree) x.price('fake', 'main', { input: 0, output: 0 });
    const run = await x.ask(x.thread(), 'hello');
    x.script.check();
    assert.deepEqual([x.run(run).state, reasonOf(x, run)], ['failed', 'connection_broke']);
    assert.deepEqual(asked(x), order);
  }
});

const OTHER: ScriptModel = { ...MAIN, provider: 'other', bindsHistory: true };
const BOUND: ScriptModel = { ...MAIN, bindsHistory: true };

for (const [where, events] of [
  ['before output', [{ error: { code: 'provider_error' } }]],
  ['during its words', [{ think: 'so' }, { text: 'half' }, { cut: true }]],
  [
    'after a call',
    [{ text: 'I look' }, { tool_call: { name: 'notes', args: { op: 'read' } } }, { cut: true }],
  ],
] as const)
  test(`switch.any_step: the first provider is cut ${where}, at each step`, async (t) => {
    for (const at of [0, 1, 2]) {
      const notes = fakeTool('notes', { read: { does: ({ n }) => words(`note ${JSON.stringify(n)}`) } });
      const step = (n: number): Turn => ({
        events: [{ think: `step ${n}` }, ...calls({ name: 'notes', args: { op: 'read', n } }).events],
      });
      const turns = [step(1), step(2), says('done', [{ think: 'enough' }])];
      turns.splice(at, 0, { events: [...events] as ScriptEvent[] });
      const x = await loopLab(t, turns, { models: [BOUND, OTHER, BACKGROUND], tools: [notes] });
      x.allow('work', 'other', { main: 'primary' });
      x.policy.allow('notes.read');
      const thread = x.thread();
      const run = await x.ask(thread, 'read them');
      x.script.check();
      assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
      // Each call ran once, in its order, and the one of the answer that broke off never.
      assert.deepEqual(
        notes.ran.map((r) => (r.args as { n?: number }).n),
        [1, 2],
      );
      assert.deepEqual(
        x.script.seen.map((s) => s.provider),
        Array.from({ length: 4 }, (_, i) => (i <= at ? 'fake' : 'other')),
      );
      for (const [i, s] of x.script.seen.entries()) {
        const states = s.blocks.filter((b) => b.state !== undefined);
        // Thoughts go only to the one that had them; from then on the second keeps its own.
        assert.equal(states.length, i <= at ? i : i - at - 1, `request ${i + 1}`);
      }
      const shown = x.messages(thread).filter((m) => m.role === 'bot');
      assert.equal(shown.at(-1)?.text, 'done');
      assert.ok(!shown.some((m) => /half|I look/.test(m.text)));
      const last = x.script.seen.at(-1)?.blocks ?? [];
      assert.equal(last.filter((b) => b.type === 'tool_call').length, 2);
      assert.equal(last.filter((b) => b.type === 'tool_result').length, 2);
    }
  });

test('model.choice: a thread set to writing uses that model from the next run, and null ends it', async (t) => {
  const x = await loopLab(t, [says('one')], { models: [MAIN, STRONG, BACKGROUND] });
  const thread = x.thread();
  await x.ask(thread, 'first');
  const set = await x.route('PUT /threads/{id}/model', { id: thread }, { choice: 'writing' });
  assert.equal(set['choice'], 'writing');
  assert.ok(Number(set['extraDayMicro']) > 0);
  const updated = x.events('thread.updated').at(-1) as { thread?: { modelChoice?: string } } | undefined;
  assert.equal(updated?.thread?.modelChoice, 'writing');
  x.script.add(says('two'));
  await x.ask(thread, 'second');
  const back = await x.route('PUT /threads/{id}/model', { id: thread }, { choice: null });
  assert.deepEqual([back['choice'], Number(back['extraDayMicro']) < 0], [null, true]);
  x.script.add(says('three'));
  await x.ask(thread, 'third');
  x.script.check();
  assert.deepEqual(
    x.script.seen.map((s) => s.model),
    ['main', 'strong', 'main'],
  );
});

test('model.choice: the writing model goes through the provider check like any other', async (t) => {
  const elsewhere = { ...STRONG, provider: 'other' };
  const x = await loopLab(t, [says('one')], { models: [MAIN, elsewhere, BACKGROUND] });
  const thread = x.thread();
  await x.route('PUT /threads/{id}/model', { id: thread }, { choice: 'writing' });
  x.allow('work', 'other', { strong: 'writing' }, { dataClasses: ['public'] });
  await x.ask(thread, 'first');
  x.script.check();
  assert.deepEqual(
    x.script.seen.map((s) => s.model),
    ['main'],
  );
});

test('model.choice: without a model for writing the choice is refused, and a new thread costs its five turns', async (t) => {
  const bare = await loopLab(t, []);
  await assert.rejects(bare.route('PUT /threads/{id}/model', { id: bare.thread() }, { choice: 'writing' }), {
    code: 'invalid_argument',
  });
  const x = await loopLab(t, [], { models: [MAIN, STRONG, BACKGROUND] });
  const { extraDayMicro } = await x.route(
    'PUT /threads/{id}/model',
    { id: x.thread() },
    { choice: 'writing' },
  );
  // Twice the prices, so as much again as the five turns cost with the usual model.
  assert.ok(
    Number(extraDayMicro) > 100_000 && Number(extraDayMicro) < 500_000,
    JSON.stringify(extraDayMicro),
  );
  await assert.rejects(x.route('PUT /threads/{id}/model', { id: 'thr_none' }, { choice: null }), {
    code: 'not_found',
  });
});

test('output.limits: 8,000 tokens for a run of the owner, 2,000 for one that nobody watches, or what the model can', async (t) => {
  const x = await loopLab(t, [says('one'), says('two')]);
  const thread = x.thread();
  await x.ask(thread, 'hello');
  await x.unattended(thread, 'Look at the news.');
  const small = await loopLab(t, [says('one')], { models: [{ ...MAIN, maxOutputTokens: 1_500 }] });
  await small.ask(small.thread(), 'hello');
  assert.deepEqual(
    [...x.script.seen, ...small.script.seen].map((s) => s.maxOutput),
    [8_000, 2_000, 1_500],
  );
});

test('an answer that is cut at its limit goes on once, and one that is cut again says so', async (t) => {
  const cut = (text: string): Turn => ({ events: [{ text }, { stop: 'length' }] });
  const x = await loopLab(t, [cut('first half'), cut('second half')]);
  const thread = x.thread();
  const run = await x.ask(thread, 'a long one');
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded');
  const [, first, second] = x.messages(thread).map((m) => m.text);
  assert.equal(first, 'first half');
  assert.match(second ?? '', /^second half\|\s+\(Cut off here: .+\)$/);
});

test('an empty answer is asked for once more, and a refusal is shown', async (t) => {
  const empty: Turn = { events: [{ stop: 'end' }] };
  const x = await loopLab(t, [empty, says('here')]);
  const thread = x.thread();
  await x.ask(thread, 'hello');
  x.script.check();
  assert.equal(x.messages(thread).at(-1)?.text, 'here');
  x.script.add(empty, empty);
  const failed = await x.ask(thread, 'and now?');
  assert.deepEqual([x.run(failed).state, reasonOf(x, failed)], ['failed', 'empty_answer']);
  x.script.script.judge = true;
  x.script.add({ events: [{ stop: 'refused' }] }, judgedAs('harm'));
  await x.ask(thread, 'something bad');
  x.script.check();
  assert.match(x.messages(thread).at(-1)?.text ?? '', /declined to answer/);
  delete x.script.script.judge;
  x.script.add(says('fine'));
  await x.ask(thread, 'something good');
  const { history } = await x.context(thread);
  assert.ok(history.some((m) => wordsOf(m).includes('declined to answer')));
});

test('model.signed: an entry that the owner did not sign as it stands names no model', async (t) => {
  const x = await loopLab(t, []);
  assert.deepEqual(modelsInForce(x.store)?.primary, main());
  const set = (column: string, value: string | null): void =>
    x.tx((tx) => {
      tx.prepare(`UPDATE policy_items SET ${column} = ? WHERE kind = 'provider_entry'`).run([value]);
    });
  const { value } = x.store.readTx((r) =>
    r.prepare("SELECT value FROM policy_items WHERE kind = 'provider_entry'").get([]),
  ) as { value: string };
  set('value', value.replace('"model":"main"', '"model":"other"'));
  assert.equal(modelsInForce(x.store), null);
  set('value', value);
  assert.deepEqual(modelsInForce(x.store)?.primary, main());
  set('signature', null);
  assert.equal(modelsInForce(x.store), null);
});
