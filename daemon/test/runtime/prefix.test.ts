import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promptPart } from '../../src/prompt/parts.ts';
import { until } from '../support/engine-start.ts';
import { type LoopOptions, MAIN, calls, loopLab, says } from '../support/loop-lab.ts';
import type { ScriptEvent, Seen, Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const NONE = { spaces: [], private: false, untrusted: false, privateSources: [] };
const headOf = (s: Seen): string => JSON.stringify(s.head.map((h) => h.body));
/** The messages of a request without provider state, which belongs to one run alone (rule 5). */
const bodies = (s: Seen | undefined): string[] =>
  (s?.blocks ?? []).filter((b) => b.state === undefined).map((b) => `${b.role} ${b.type} ${b.body}`);
const startsWith = (long: readonly string[], short: readonly string[]): boolean =>
  short.every((b, i) => long[i] === b);

async function lab(t: Parameters<typeof loopLab>[0], turns: Turn[], o: LoopOptions = {}) {
  const files = { soul: 'I am calm.', recall: 0 };
  const notes = fakeTool('notes', { read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) } });
  const x = await loopLab(t, turns, {
    ...o,
    models: [{ ...MAIN, bindsHistory: true }],
    tools: [notes],
    extend() {
      promptPart('bot', () => Promise.resolve({ soul: files.soul }), ['soul']);
      promptPart('volatile', () =>
        Promise.resolve({ recall: `memory ${++files.recall}`, openLoops: '', labels: NONE }),
      );
    },
  });
  x.policy.allow('notes.read');
  return { x, files };
}
const think: ScriptEvent = { think: 'what now' };
const read = (n: number): Turn => ({
  events: [think, ...calls({ name: 'notes', args: { op: 'read', n } }).events],
});

test('prefix.twenty_turns, history.append_only: one digest through tools, steering, a restart, an edit and time', async (t) => {
  const { x, files } = await lab(t, []);
  const thread = x.thread();
  /** The last request of each run, and the first. */
  const runs: { first: Seen; last: Seen }[] = [];
  for (let n = 1; n <= 20; n++) {
    const from = x.script.seen.length;
    if (n === 7) {
      // A word of the owner while the answer is on its way.
      x.script.add(
        { events: [think, { text: 'on it' }, { stall_ms: 1_000 }, { stop: 'end' }] },
        says('and that'),
      );
      const said = x.deltas.length;
      const run = x.say(thread, `turn ${n}`);
      await until('it speaks', () => x.deltas.length > said);
      x.say(thread, 'the blue one');
      await x.clock.advance(1_000);
      await x.settled(run);
    } else {
      x.script.add(...(n % 3 === 0 ? [read(n), read(n + 100)] : []), says(`answer ${n}`, [think]));
      await x.ask(thread, `turn ${n}`);
    }
    x.script.check();
    const [first, last] = [x.script.seen[from], x.script.seen.at(-1)];
    assert.ok(first !== undefined && last !== undefined);
    runs.push({ first, last });
    if (n === 5) files.soul = 'I am loud.';
    if (n === 10) await x.crash();
    if (n === 12) await x.clock.jump(3 * 60_000);
    await x.clock.advance(30_000);
  }
  const { seen } = x.script;
  assert.equal(new Set(seen.map(headOf)).size, 1);
  assert.equal(x.sessions(thread).length, 1);
  console.log(`prefix: one digest over ${seen.length} requests in 20 turns`);
  assert.ok(seen.every((s) => !JSON.stringify(s.head).includes('loud')));

  // Every request starts with all of the one before: nothing that was sent is edited, moved or removed.
  for (const [i, s] of seen.entries())
    assert.ok(startsWith(bodies(s), bodies(seen[i - 1])), `request ${i + 1}`);
  // State stays in its run, on every request of it.
  for (const { first, last } of runs) {
    assert.ok(first.blocks.every((b) => b.state === undefined));
    const own = last.blocks.slice(first.blocks.length);
    assert.equal(
      own.filter((b) => b.state !== undefined).length,
      own.filter((b) => b.type === 'state').length,
    );
  }
  // A new conversation has the edited files.
  x.script.add(says('hello'));
  await x.ask(x.thread(), 'hello');
  assert.ok(JSON.stringify(x.script.seen.at(-1)?.head).includes('I am loud.'));
});

test('history.append_only: after a pause longer than any cache the old recalled texts go, once, and stay away', async (t) => {
  const { x } = await lab(t, []);
  const thread = x.thread();
  const ask = async (text: string): Promise<string[]> => {
    x.script.add(read(1), says(`answer to ${text}`, [think]));
    await x.ask(thread, text);
    x.script.check();
    return bodies(x.script.seen.at(-1));
  };
  const recalled = (b: readonly string[]): string[] => b.flatMap((s) => /memory \d+/.exec(s) ?? []);
  await ask('one');
  await x.clock.advance(4 * 60_000);
  assert.deepEqual(recalled(await ask('two')), ['memory 1', 'memory 2']);
  await x.clock.advance(15 * 60_000);
  const third = await ask('three');
  assert.deepEqual(recalled(third), ['memory 3']);
  await x.crash();
  const fourth = await ask('four');
  assert.deepEqual(recalled(fourth), ['memory 3', 'memory 4']);
  assert.ok(startsWith(fourth, third));
});

test('cache marks: each request marks a place that an earlier one had marked over the same bytes, and at most two', async (t) => {
  const { x } = await lab(
    t,
    [read(1), read(2), says('done', [think]), says('again'), read(3), says('last')],
    {
      wire_: 'anthropic',
    },
  );
  const thread = x.thread();
  for (const text of ['one', 'two', 'three']) await x.ask(thread, text);
  x.script.check();
  /** For each mark of a request, everything up to it. */
  const marked = x.script.seen.map((s) =>
    s.blocks.flatMap((b, i) => (b.mark ? [JSON.stringify(s.blocks.slice(0, i + 1).map((c) => c.body))] : [])),
  );
  for (const [i, here] of marked.entries()) {
    assert.ok(here.length >= 1 && here.length <= 2, `request ${i + 1}`);
    const before = new Set(marked.slice(0, i).flat());
    if (i > 0)
      assert.ok(
        here.some((m) => before.has(m)),
        `request ${i + 1} reads nothing back`,
      );
    const head = (x.script.seen[i]?.head ?? []).filter((h) => h.mark).length;
    assert.ok(head >= 1 && head + here.length <= 4, `request ${i + 1}`);
  }
});

/** How far before a mark the service looks for something it has written (its own documentation). */
const LOOKS_BACK = 20;

test('cache marks: a service that looks back 20 blocks finds all it has, however much a step added and after a request that broke off', async (t) => {
  // Without thoughts: those leave the history with their run, and what stood behind them reads otherwise (rule 5).
  const pages = (...n: number[]): Turn =>
    calls(...n.map((k) => ({ name: 'notes', args: { op: 'read', n: k } })));
  const many = pages(...Array.from({ length: 22 }, (_, n) => n));
  const broken: Turn = { events: [{ text: 'I be' }, { cut: true }] };
  const x = await loopLab(t, [pages(1), many, broken, pages(50), says('done'), broken, many, says('again')], {
    ...{ models: [MAIN], wire_: 'anthropic' },
    tools: [fakeTool('notes', { read: { does: ({ n }) => words(`page ${JSON.stringify(n)}`) } })],
  });
  x.policy.allow('notes.read');
  // It is asked again by itself only where that costs nothing.
  x.price('fake', 'main', { input: 0, output: 0 });
  const thread = x.thread();
  for (const text of ['one', 'two']) await x.ask(thread, text);
  x.script.check();
  const { seen } = x.script;
  assert.equal(seen.length, 8);
  const upTo = (s: Seen, i: number): string => JSON.stringify(s.blocks.slice(0, i + 1).map((b) => b.body));

  /** The last block of each request that the service finds again, with marks at these places; -1 for none. */
  const found = (marksOf: (s: Seen) => number[]): { at: number; had: number }[] => {
    const written = new Set<string>();
    let had = -1;
    return seen.map((s, n) => {
      const marks = marksOf(s);
      const places = marks.flatMap((m) => Array.from({ length: LOOKS_BACK + 1 }, (_, k) => m - k));
      const result = { at: Math.max(-1, ...places.filter((i) => i >= 0 && written.has(upTo(s, i)))), had };
      // One that broke off is not counted on: nobody knows whether it was written.
      if (n !== 2 && n !== 5) {
        for (const m of marks) written.add(upTo(s, m));
        had = Math.max(...marks);
      }
      return result;
    });
  };
  const ours = found((s) => s.blocks.flatMap((b, i) => (b.mark ? [i] : [])));
  for (const [n, { at, had }] of ours.entries())
    assert.equal(at, had, `request ${n + 1} finds ${at} of ${had}`);
  assert.ok(seen.every((s) => s.blocks.filter((b) => b.mark).length <= 2));
  // Steps of 44 blocks: a first mark that sits 15 blocks before the second looks back over 35 of them and finds less.
  const fifteen = found((s) => [s.blocks.length - 16, s.blocks.length - 1].filter((i) => i >= 0));
  assert.ok(fifteen.some(({ at, had }) => at < had));
});
