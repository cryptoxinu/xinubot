import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRef } from '../../src/models/types.ts';
import { textTokens } from '../../src/prompt/estimate.ts';
import { tokensOf } from '../../src/runtime/history.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import {
  BACKGROUND,
  type LoopTest,
  MAIN,
  calls,
  filler,
  loopLab,
  requestTokens,
  says,
  textOf,
} from '../support/loop-lab.ts';
import type { ScriptModel, Turn } from '../support/scripted-provider/script.ts';
import type { Tool } from '../../src/tools/types.ts';
import { fakeTool, words } from '../support/tool-start.ts';

/** Counts as the estimate does, so that the thresholds lie where the numbers say. */
const SAME = { tokensPerByte: 1 / 3.5 };
const LOG = says('## Goal\n- 2027-01-15 08:00: buy the blue lamp LX-440');
const TOO_LONG = { error: { code: 'context_too_long' } } as const;
const background = { ...BACKGROUND, ...SAME, provider: 'notes' };

/** A chain of models, one at each provider, in this order. */
async function lab(
  t: Parameters<typeof loopLab>[0],
  chain: Partial<ScriptModel>[],
  tools: Tool[] = [],
  soul?: string,
): Promise<LoopTest> {
  const models = chain.map((m, i): ScriptModel => ({ ...MAIN, ...SAME, provider: `p${i + 1}`, ...m }));
  const [primary, ...fallback] = models.map(({ provider, model }): ModelRef => ({ provider, model }));
  assert.ok(primary !== undefined);
  const model = { primary, fallback, background: { provider: 'notes', model: 'background' } };
  return loopLab(t, [], {
    models: [...models, background],
    tools,
    extend: () =>
      soul === undefined
        ? void promptPart('bot', () => Promise.resolve({ model }), ['model'])
        : void promptPart('bot', () => Promise.resolve({ model, soul }), ['model', 'soul']),
  });
}
/** A model that refuses whatever is larger than `most`, as its provider counts. */
const upTo = (x: LoopTest, most: number, answer: Turn): Turn => ({
  get events() {
    return requestTokens(x.script.seen.at(-1)) > most ? [TOO_LONG] : answer.events;
  },
});
const seenBy = (x: LoopTest, from = 0): string[] =>
  x.script.seen.slice(from).map((s) => (s.model === 'background' ? 'log' : s.provider));
const ok = (x: LoopTest, run: string): void =>
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));

test('too_long.twice: a model that refuses at 60 percent of its window: one compaction, one retry that fits', async (t) => {
  const contextTokens = 32_000;
  const most = contextTokens * 0.6;
  const x = await lab(t, [{ contextTokens }]);
  const thread = x.thread();
  for (const n of [1, 2]) {
    x.script.add(upTo(x, most, says(`answer ${n}`)));
    ok(x, await x.ask(thread, filler(7_500, `q${n}`)));
  }
  x.script.add(upTo(x, most, says('no')), LOG, upTo(x, most, says('done')));
  ok(x, await x.ask(thread, `And the lamp? ${filler(4_000, 'q3')}`));
  x.script.check();
  assert.deepEqual(seenBy(x, 2), ['p1', 'log', 'p1']);
  const [refused, , again] = x.script.seen.slice(2);
  assert.ok(requestTokens(refused) > most);
  // Three quarters of what was refused is its window for the rest of the run, and the request is well inside.
  assert.ok(requestTokens(again) < requestTokens(refused) * 0.75);
  assert.match(textOf(again), /And the lamp\?/);
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );
  assert.equal(x.messages(thread).at(-1)?.text, 'done');
});

test('too_long.twice: after a second refusal the next model answers; with none left the run fails', async (t) => {
  const refuses: Turn = { events: [TOO_LONG] };
  const x = await lab(t, [{}, {}]);
  const thread = x.thread();
  x.script.add(says('answer 1'), says('answer 2'));
  for (const n of [1, 2]) ok(x, await x.ask(thread, filler(9_000, `q${n}`)));
  x.script.add(refuses, LOG, refuses, says('done'));
  ok(x, await x.ask(thread, 'And the lamp?'));
  x.script.check();
  assert.deepEqual(seenBy(x, 2), ['p1', 'log', 'p1', 'p2']);
  assert.match(textOf(x.script.seen.at(-1)), /And the lamp\?/);
  assert.equal(x.sessions(thread).length, 2, 'the second model takes what the first refused');

  const y = await lab(t, [{}]);
  const other = y.thread();
  y.script.add(says('answer 1'), says('answer 2'));
  for (const n of [1, 2]) ok(y, await y.ask(other, filler(9_000, `q${n}`)));
  y.script.add(refuses, LOG, refuses);
  const run = await y.ask(other, `And this? ${filler(9_000, 'more')}`);
  y.script.check();
  assert.deepEqual([y.run(run).state, y.run(run).stateReason], ['failed', 'context_too_long']);
  const told = y.messages(other).at(-1);
  assert.equal(told?.role, 'system');
  assert.match(told.text, /more to read than the model can take/);
  // The next run asks it again: what a refusal has taught holds for one run.
  y.script.add(says('Yes?'));
  ok(y, await y.ask(other, 'Still there?'));
});

for (const [name, breaks] of [
  ['before a word', [{ error: { code: 'provider_quota' } }]],
  ['in the middle of a word', [{ text: 'So the' }, { cut: true }]],
] as [string, Turn['events']][])
  test(`switch.smaller_window: from a model with 1M to one with 128K at 100,000 tokens, broken off ${name}`, async (t) => {
    let size = (): Promise<number> => Promise.resolve(12_000);
    const read = fakeTool('pages', {
      // Characters of three bytes, so that a result can be large and is not cut.
      read: { does: async () => words('\u20ac'.repeat(Math.floor(((await size()) * 3.5) / 3))) },
    });
    // The first counts fewer tokens than the estimate, so that so much is still under its limit within a run.
    const x = await lab(
      t,
      [{ contextTokens: 1_000_000, tokensPerByte: 0.85 / 3.5 }, { contextTokens: 128_000 }],
      [read],
    );
    x.policy.allow('pages.read');
    const thread = x.thread();
    const page = (n: number): Turn => calls({ name: 'pages', args: { op: 'read', n } });
    size = async () => {
      if (read.ran.length < 9) return 11_000;
      const { session } = await x.context(thread);
      const fixed = Object.values(session.prefix.tokens).reduce((n, k) => n + k, 0);
      const steps = await x.modelSteps(thread);
      const all = steps.flatMap((s) => [...s.input, ...(s.output === null ? [] : [s.output])]);
      return 100_000 - fixed - tokensOf(all, 'volatile') - textTokens('id_9_0');
    };
    for (let n = 0; n < 9; n++) x.script.add(page(n));
    x.script.add({ events: breaks }, LOG, upTo(x, 128_000, says('So the pages say nothing.')));
    ok(x, await x.ask(thread, 'Read the nine pages.'));
    x.script.check();
    assert.deepEqual(seenBy(x, 8), ['p1', 'p1', 'log', 'p2']);
    const broken = requestTokens(x.script.seen.at(-3));
    assert.ok(broken > 99_900 && broken < 101_000, `${broken}`);
    assert.equal(x.sessions(thread).length, 2);
    assert.equal(read.ran.length, 9, 'nothing is read again');
    const last = x.script.seen.at(-1);
    assert.ok(requestTokens(last) < 30_000);
    assert.match(textOf(last), /Read the nine pages\./);
    const ids = (type: string): string[] =>
      (last?.blocks ?? []).flatMap((b) =>
        b.type === type ? [String((JSON.parse(b.body) as string[])[0])] : [],
      );
    assert.ok(ids('tool_call').length > 0);
    assert.deepEqual(ids('tool_call'), ids('tool_result'));
    assert.equal(x.messages(thread).at(-1)?.text, 'So the pages say nothing.');
  });

test("fit.owner_whole: the owner's own words go whole to the first model that has the room", async (t) => {
  // 30,000 tokens in a text that is short enough for one block.
  const typed = `${'\u20ac'.repeat(35_000)} and the last word is lamp`;
  const x = await lab(t, [{ contextTokens: 32_000 }, { contextTokens: 1_000_000 }]);
  x.script.add(says('read it all'));
  ok(x, await x.ask(x.thread(), typed));
  x.script.check();
  assert.deepEqual(seenBy(x), ['p2']);
  assert.ok(textOf(x.script.seen[0]).endsWith(typed));

  // The conversation before it is shortened, and it is not.
  const z = await lab(t, [{ contextTokens: 64_000 }]);
  const thread = z.thread();
  z.script.add(...[1, 2, 3].map((n) => says(`answer ${n}`)));
  for (const n of [1, 2, 3]) ok(z, await z.ask(thread, filler(9_000, `q${n}`)));
  z.script.add(LOG, says('read it all'));
  ok(z, await z.ask(thread, typed));
  z.script.check();
  assert.ok(textOf(z.script.seen.at(-1)).endsWith(typed));

  // No model has the room: nobody is asked, and the owner reads why and how much may be sent.
  const y = await lab(t, [{ contextTokens: 32_000 }]);
  const small = y.thread();
  const run = await y.ask(small, typed);
  assert.deepEqual([y.run(run).state, y.run(run).stateReason], ['failed', 'context_too_long']);
  assert.equal(y.script.seen.length, 0);
  const told = y.messages(small).at(-1);
  assert.equal(told?.role, 'system');
  const most = Number(/at most about ([\d,]+) characters\.$/.exec(told.text)?.[1]?.replaceAll(',', ''));
  assert.ok(most > 15_000 && most < typed.length, told.text);
  // One of that length is read, and the long one does not come back.
  y.script.add(says('that is better'));
  ok(y, await y.ask(small, '\u20ac'.repeat(most)));
  assert.doesNotMatch(textOf(y.script.seen.at(-1)), /last word is lamp/);
});

test('fit.own_texts: where what a bot is told before every message fills the window alone, the next model answers', async (t) => {
  const soul = filler(20_000, 'told');
  const x = await lab(t, [{ contextTokens: 16_000 }, { contextTokens: 1_000_000 }], [], soul);
  x.script.add(says('Good morning.'));
  ok(x, await x.ask(x.thread(), 'Good morning'));
  x.script.check();
  assert.deepEqual(seenBy(x), ['p2']);

  // With no other model the owner hears which one it is, and is not asked for a shorter message.
  const y = await lab(t, [{ contextTokens: 16_000 }], [], soul);
  const thread = y.thread();
  const run = await y.ask(thread, 'Good morning');
  assert.deepEqual([y.run(run).state, y.run(run).stateReason], ['failed', 'context_too_long']);
  assert.equal(y.script.seen.length, 0);
  const told = y.messages(thread).at(-1)?.text ?? '';
  assert.ok(told.includes(MAIN.model), told);
  assert.match(told, /Choose a model that reads more at once/);
  assert.doesNotMatch(told, /at most about/);
});

test('fit.owner_whole: what was pasted is cut, and what was typed beside it is not', async (t) => {
  const x = await lab(t, [{ contextTokens: 32_000 }]);
  const mine = filler(5_000, 'mine');
  const run = await x.sendBlocks(x.thread(), [
    { type: 'text', text: mine, inputKind: 'typed' },
    { type: 'text', text: filler(28_000, 'theirs'), inputKind: 'pasted' },
  ]);
  assert.equal(x.run(run).state, 'failed', 'the script has no turn');
  const [seen] = x.script.seen;
  assert.ok(seen?.blocks.some((b) => b.text === mine));
  assert.match(textOf(seen), /characters are left out here/);
  assert.ok(requestTokens(seen) < 32_000);
});
