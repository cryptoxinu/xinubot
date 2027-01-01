import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textTokens } from '../../src/prompt/estimate.ts';
import { tokensOf } from '../../src/runtime/history.ts';
import { readBlob } from '../../src/tools/stored.ts';
import {
  BACKGROUND,
  type LoopOptions,
  type LoopTest,
  MAIN,
  calls,
  filler,
  loopLab,
  requestTokens,
  says,
  textOf,
  wordsOf,
} from '../support/loop-lab.ts';
import { choosesMain } from '../support/named-model.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { aroundReconcile, until } from '../support/engine-start.ts';
import { fakeTool, words } from '../support/tool-start.ts';

/** Counts as the estimate does, so that the thresholds lie where the numbers say. */
const SAME = { tokensPerByte: 1 / 3.5 };
const bound = { ...MAIN, ...SAME, bindsHistory: true };
const LOG = says('## Goal\n- 2027-01-15 08:00: buy the blue lamp LX-440');
const think = { think: 'what comes next' };
/** Without a count of the provider the estimate stands as it is. */
const uncounted = { usage: 'omit' } as const;

const fixedOf = (tokens: Record<string, number>): number => Object.values(tokens).reduce((n, t) => n + t, 0);
/** What stands in the context before the next message, as rule 28 counts it. */
async function sizeOf(x: LoopTest, thread: string): Promise<number> {
  const { session, history } = await x.context(thread);
  return fixedOf(session.prefix.tokens) + tokensOf(history, 'volatile');
}

async function lab(t: Parameters<typeof loopLab>[0], turns: Turn[], o: LoopOptions = {}): Promise<LoopTest> {
  return loopLab(t, turns, { models: [bound, { ...BACKGROUND, ...SAME }], ...o });
}

for (const [target, compacted] of [
  [39_999, false],
  [40_001, true],
] as const)
  test(`compaction.cases: between turns, ${target} tokens ${compacted ? 'start one' : 'do not'}`, async (t) => {
    const x = await lab(
      t,
      [1, 2, 3, 4].map((n) => says(`answer ${n}`, [think, uncounted])),
    );
    const thread = x.thread();
    for (let n = 1; n <= 4; n++) await x.ask(thread, `word ${n}: ${filler(9_000, `q${n}`)}`);
    const left = target - (await sizeOf(x, thread));
    assert.ok(left > 500 && left < 5_000, `${left}`);
    if (compacted) x.script.add(LOG);
    x.script.add(says('done', [think]));
    const run = await x.ask(thread, filler(left, 'last'));
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    x.script.check();
    assert.deepEqual(
      x.sessions(thread).map((s) => s['reason']),
      compacted ? ['new', 'compaction'] : ['new'],
    );
    const last = x.script.seen.at(-1);
    assert.equal(last?.model, 'main');
    if (!compacted) return;
    assert.ok(requestTokens(last) < 25_000, `${requestTokens(last)}`);
    // The log, the owner's own words beside it, and the end of the conversation as it was.
    assert.match(textOf(last), /blue lamp LX-440/);
    assert.match(textOf(last), /answer 4/);
    const log = x.script.seen.at(-2);
    assert.equal(log?.model, 'background');
    assert.equal(log.tools.length, 0);
    assert.doesNotMatch(JSON.stringify(last), /state\d+\./);
    const [first, second] = x.sessions(thread);
    assert.equal(second?.['compacted_from'], first?.['id']);
    // The next run goes on from the new session.
    x.script.add(says('and on', [think]));
    await x.ask(thread, 'and then?');
    x.script.check();
    assert.ok(textOf(x.script.seen.at(-1)).startsWith(textOf(last)));
  });

test('compaction.cases: within a run it starts above 90,000 tokens, and no call loses its result', async (t) => {
  for (const over of [false, true]) {
    let size = (): Promise<number> => Promise.resolve(0);
    const read = fakeTool('pages', {
      // Characters of three bytes, so that a result can be large and is not cut.
      read: {
        does: async () => words('\u20ac'.repeat(Math.floor(((await size()) * 3.5) / 3))),
      },
    });
    const page = (n: number): Turn => ({
      events: [think, uncounted, ...calls({ name: 'pages', args: { op: 'read', n } }).events],
    });
    const x = await lab(
      t,
      Array.from({ length: 8 }, (_, i) => page(i)),
      { tools: [read] },
    );
    x.policy.allow('pages.read');
    const thread = x.thread();
    size = async () => {
      if (read.ran.length < 8) return 12_000;
      const { session, history } = await x.context(thread);
      // The state in the answers of this run counts too: it is sent.
      const steps = await x.modelSteps(thread);
      const all = steps.flatMap((s) => [...s.input, ...(s.output === null ? [] : [s.output])]);
      assert.ok(history.length > 0);
      const target = over ? 90_005 : 89_995;
      return target - fixedOf(session.prefix.tokens) - tokensOf(all, 'volatile') - textTokens('id_8_0');
    };
    if (over) x.script.add(LOG);
    x.script.add(says('all read'));
    const run = await x.ask(thread, 'Read all eight pages, please.');
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    x.script.check();
    assert.equal(x.sessions(thread).length, over ? 2 : 1);
    assert.equal(read.ran.length, 8);
    if (!over) continue;
    const last = x.script.seen.at(-1);
    assert.match(textOf(last), /Read all eight pages, please\./);
    assert.match(textOf(last), /Now: /);
    const ids = (type: string): string[] =>
      (last?.blocks ?? []).flatMap((b) =>
        b.type === type ? [String((JSON.parse(b.body) as string[])[0])] : [],
      );
    assert.ok(ids('tool_call').length > 0);
    assert.deepEqual(ids('tool_call'), ids('tool_result'));
  }
});

test('compaction.cases: notes are saved first, with nothing else to use and nothing shown', async (t) => {
  const notes = fakeTool('notes', { save: { effect: 'internal_write', flush: true }, read: {} });
  const x = await lab(
    t,
    [1, 2, 3, 4].map((n) => says(`answer ${n}`)),
    { tools: [notes] },
  );
  x.policy.allow('notes.save', 'notes.read');
  const thread = x.thread();
  for (let n = 1; n <= 4; n++) await x.ask(thread, filler(9_500, `q${n}`));
  const save = { name: 'notes', args: { op: 'save', text: 'the lamp is blue' } };
  x.script.add(
    calls(save, { name: 'notes', args: { op: 'read' } }),
    calls(save),
    calls(save),
    LOG,
    says('done'),
  );
  const shown = x.messages(thread).length;
  const run = await x.ask(thread, filler(3_000, 'last'));
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  x.script.check();
  assert.deepEqual(
    notes.ran.map((r) => r.op),
    ['save', 'save', 'save'],
    'three requests at most, and no reading',
  );
  const flush = x.script.seen.at(-5);
  assert.equal(flush?.model, 'background');
  assert.deepEqual(flush.tools, x.script.seen[0]?.tools);
  assert.deepEqual(
    flush.head.map((h) => h.body),
    x.script.seen[0]?.head.map((h) => h.body),
  );
  assert.equal(x.messages(thread).length, shown + 2);
  // Nothing of that turn is a part of the conversation.
  assert.doesNotMatch(textOf(x.script.seen.at(-1)), /about to be shortened/);
});

test('compaction.cases: a model that fails leaves the notes to code, and the owner stays word for word', async (t) => {
  const x = await lab(
    t,
    [1, 2, 3, 4].map((n) => says(`answer ${n}`)),
  );
  const thread = x.thread();
  await x.ask(thread, filler(9_000, 'q1'));
  await x.ask(thread, filler(9_000, 'q2'));
  await x.ask(thread, 'My number at the desk is 4417-B, and never call before nine.');
  await x.ask(thread, filler(16_000, 'q4'));
  x.script.add(
    { events: [{ error: { code: 'provider_error' } }] },
    { events: [{ error: { code: 'provider_error' } }] },
  );
  x.script.add(says('done'));
  const run = await x.ask(thread, filler(8_000, 'last'));
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  x.script.check();
  const last = textOf(x.script.seen.at(-1));
  assert.match(last, /My number at the desk is 4417-B, and never call before nine\./);
  assert.match(last, /code wrote these notes from the record/);
  assert.ok(requestTokens(x.script.seen.at(-1)) < 25_000);
});

test('compaction.cases: a crash before the commit leaves the old session in force', async (t) => {
  const x = await lab(
    t,
    [1, 2, 3, 4].map((n) => says(`answer ${n}`)),
  );
  const thread = x.thread();
  for (let n = 1; n <= 4; n++) await x.ask(thread, filler(9_500, `q${n}`));
  // The log is being written when the process dies.
  x.script.add({ events: [{ stall_ms: 60_000 }, { stop: 'end' }] });
  const run = x.say(thread, filler(3_000, 'last'));
  await until('the log is asked for', () => x.script.seen.length === 5);
  aroundReconcile(x, (reconcile) => {
    assert.equal(x.sessions(thread).length, 1);
    reconcile();
  });
  x.script.add(LOG, says('done'));
  await x.crash();
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );
  const read = x.script.seen.at(-1)?.blocks.filter((b) => b.text?.startsWith('last 0') === true);
  assert.equal(read?.length, 1, 'the message is read once');
});

const small = { ...bound, provider: 'small', model: 'main', contextTokens: 32_000, bindsHistory: false };

test('compaction.cases: a move to a model with a smaller window, between turns and within a run', async (t) => {
  // Between turns: 30,000 tokens are nothing for the first model and too many for the second.
  const x = await lab(
    t,
    [1, 2, 3].map((n) => says(`answer ${n}`)),
    {
      models: [bound, { ...BACKGROUND, ...SAME }, small],
    },
  );
  const thread = x.thread();
  for (let n = 1; n <= 3; n++) await x.ask(thread, filler(9_500, `q${n}`));
  x.allow('work', 'fake', { background: 'background' });
  x.script.add(LOG, { ...says('done'), expect: { provider: 'small' } });
  const run = await x.ask(thread, 'and now?');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  x.script.check();
  assert.ok(requestTokens(x.script.seen.at(-1)) < 22_400);

  // Within a run: the first model breaks off in the middle of a word, and the second takes the step over.
  const read = fakeTool('pages', { read: { does: () => words('\u20ac'.repeat(12_000)) } });
  const y = await lab(t, [], { models: [bound, { ...BACKGROUND, ...SAME }, small], tools: [read] });
  y.policy.allow('pages.read');
  const page = (n: number): Turn => calls({ name: 'pages', args: { op: 'read', n } });
  y.script.add(...[1, 2, 3].map(page), { events: [{ text: 'So the' }, { cut: true }] }, LOG);
  y.script.add({ ...says('So the pages say nothing.'), expect: { provider: 'small' } });
  const other = y.thread();
  const second = await y.ask(other, 'Read the three pages.');
  assert.equal(y.run(second).state, 'succeeded', y.f.lines.slice(-8).join(''));
  y.script.check();
  assert.equal(read.ran.length, 3, 'nothing is read again');
  assert.ok(requestTokens(y.script.seen.at(-1)) < 24_000);
  assert.match(textOf(y.script.seen.at(-1)), /Read the three pages\./);
  assert.deepEqual(
    y.messages(other).map((m) => m.text),
    ['Read the three pages.', 'So the pages say nothing.'],
  );
});

test('compaction.cases: a pasted text or a result larger than what is left is cut, and the whole is a file', async (t) => {
  const tiny = { ...bound, contextTokens: 20_000, maxOutputTokens: 4_000, bindsHistory: false };
  const read = fakeTool('pages', {
    read: { does: () => words(`first ${'\u20ac'.repeat(13_900)} last`) },
  });
  const x = await lab(t, [], { models: [tiny, { ...BACKGROUND, ...SAME }], tools: [read] });
  x.policy.allow('pages.read');
  const thread = x.thread();
  const page = { name: 'pages', args: { op: 'read' } };
  x.script.add(calls(page, { ...page, args: { op: 'read', n: 2 } }), LOG, says('read'));
  const pasted = filler(25_000, 'long');
  const run = await x.sendBlocks(thread, [
    { type: 'text', text: 'Please read them.', inputKind: 'typed' },
    { type: 'text', text: pasted, inputKind: 'pasted' },
  ]);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  for (const s of x.script.seen.filter((s) => s.model === 'main'))
    assert.ok(requestTokens(s) <= 16_100, `${requestTokens(s)}`);
  const first = textOf(x.script.seen[0]);
  assert.match(first, /Please read them\./);
  const [, file] = /The whole text is the file ([0-9a-f]{64})/.exec(first) ?? [];
  assert.ok(file !== undefined);
  const whole = new TextDecoder().decode(await readBlob(x.h.port('blobs'), file));
  assert.equal(whole, pasted);
  assert.match(textOf(x.script.seen.at(-1)), /The whole text is the file/);
  assert.equal(wordsOf((await x.modelSteps(run)).at(-1)?.output ?? null), 'read');
});

for (const isNamed of [true, false])
  test(`compaction.named: ${isNamed ? 'a talk is shortened for a model that was named by that one alone' : 'without a name the usual one shortens it, and has the new message before it'}`, async (t) => {
    let isNow = false;
    const notes = fakeTool('notes', { save: { effect: 'internal_write', flush: true } });
    const x = await lab(
      t,
      [1, 2, 3, 4].map((n) => says(`answer ${n}`)),
      { tools: [notes], extend: (h) => choosesMain(h, () => isNow) },
    );
    x.policy.allow('notes.save');
    const thread = x.thread();
    for (let n = 1; n <= 4; n++) await x.ask(thread, filler(9_500, `q${n}`));
    isNow = isNamed;
    const before = x.script.seen.length;
    x.script.add(says('Nothing to save.'), LOG, says('done'));
    const run = await x.ask(thread, `What is a good name for a boat? ${filler(3_000, 'last')}`);
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    x.script.check();
    const asked = x.script.seen.slice(before);
    const shortens = isNamed ? 'main' : 'background';
    assert.deepEqual(
      asked.map((s) => s.model),
      [shortens, shortens, 'main'],
    );
    assert.match(
      textOf(asked[0]),
      /a good name for a boat/,
      'what is asked now stands before whoever saves notes',
    );
    assert.deepEqual(
      x.sessions(thread).map((s) => s['reason']),
      ['new', 'compaction'],
    );
  });
