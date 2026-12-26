import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttemptGate, ModelEvent, ModelRequest } from '../../src/models/types.ts';
import { until } from '../support/engine-start.ts';
import { BACKGROUND, type LoopTest, MAIN, calls, filler, loopLab, says } from '../support/loop-lab.ts';
import { dayPrice } from '../support/model-lab.ts';
import type { ScriptModel, Turn } from '../support/scripted-provider/script.ts';
import { fakeTool } from '../support/tool-start.ts';

/** What the model layer asks of whoever calls it (the audit of L04, "Integration responsibilities"). */

interface Watched {
  gates: AttemptGate[];
  opened: number;
  closed: number;
}
/** Sees every request to the model layer. `instead` answers one in its place. */
function watch(
  x: LoopTest,
  o: {
    gate?: (g: AttemptGate) => void;
    instead?: (req: ModelRequest, n: number) => ModelEvent[] | null;
  } = {},
): Watched {
  const seen: Watched = { gates: [], opened: 0, closed: 0 };
  const client = x.h.port('modelClient');
  const stream = client.stream.bind(client);
  client.stream = async function* (req, signal) {
    if (!seen.gates.includes(req.attempts)) o.gate?.(req.attempts);
    seen.gates.push(req.attempts);
    seen.opened += 1;
    try {
      const other = o.instead?.(req, seen.opened) ?? null;
      if (other === null) yield* stream(req, signal);
      else yield* other;
    } finally {
      seen.closed += 1;
    }
  };
  return seen;
}
const holds = (x: LoopTest) =>
  x.store.readTx((r) => r.prepare('SELECT step_id, attempt, state FROM reservations ORDER BY rowid').all([]));
const reasonOf = (x: LoopTest, run: string): unknown =>
  x.events('run.state').findLast((e) => e['runId'] === run)?.['reason'];
const read = calls({ name: 'notes', args: { op: 'read' } });

test('client.gate: all requests of a run go through one gate, and another run has its own', async (t) => {
  const x = await loopLab(t, [read, read, says('done'), says('again')], {
    tools: [fakeTool('notes', { read: {} })],
  });
  x.policy.allow('notes.read');
  const seen = watch(x);
  const thread = x.thread();
  await x.ask(thread, 'one');
  await x.ask(thread, 'two');
  assert.equal(seen.gates.length, 4);
  assert.equal(new Set(seen.gates.slice(0, 3)).size, 1);
  assert.notEqual(seen.gates[3], seen.gates[0]);
});

test('client.requote: a price that changes while the budget thinks gives two tickets for one attempt', async (t) => {
  const x = await loopLab(t, [says('done')]);
  let n = 0;
  watch(x, {
    gate(g) {
      const before = g.before.bind(g);
      g.before = async (a) => {
        const ticket = await before(a);
        if (n++ < 2) x.price('fake', 'main', { ...dayPrice('main'), output: 11_000_000 + n });
        return ticket;
      };
    },
  });
  const run = await x.ask(x.thread(), 'hello');
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.deepEqual(
    holds(x).map((h) => [h['attempt'], h['state']]),
    [
      [1, 'released'],
      [1, 'released'],
      [1, 'settled'],
    ],
  );
  assert.equal(x.script.seen.length, 1);
  const used = x.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM usage').get([]));
  assert.equal(used?.['n'], 1);
});

test('client.accounting: a run whose cost cannot be written down asks nobody again', async (t) => {
  const x = await loopLab(t, [read], { tools: [fakeTool('notes', { read: {} })] });
  x.policy.allow('notes.read');
  watch(x, { gate: (g) => (g.after = () => Promise.reject(new Error('the disk is full'))) });
  const run = await x.ask(x.thread(), 'hello');
  x.script.check();
  assert.deepEqual([x.run(run).state, reasonOf(x, run)], ['failed', 'accounting_failed']);
  // The engine counts what is left open in full.
  assert.deepEqual(
    holds(x).map((h) => h['state']),
    ['settled'],
  );
});

test('client.close: a stream that nobody reads any more is closed, and its cost is settled', async (t) => {
  const stalls: Turn = {
    events: [{ text: 'I begin' }, { stall_ms: 60_000 }, { text: 'x' }, { stop: 'end' }],
  };
  const x = await loopLab(t, [stalls]);
  const seen = watch(x);
  const thread = x.thread();
  const run = x.say(thread, 'hello');
  await until('it speaks', () => x.deltas.length > 0);
  x.say(thread, 'stop');
  await x.settled(run);
  await until('it is closed', () => seen.closed === 1);
  assert.equal(x.run(run).state, 'cancelled');
  assert.deepEqual(
    holds(x).map((h) => [h['attempt'], h['state']]),
    [[1, 'settled']],
  );
  assert.equal(x.messages(thread).find((m) => m.role === 'bot')?.text, 'I begin');
});

test('client.partial: a call in an answer that was cut at its limit is not made', async (t) => {
  const notes = fakeTool('notes', { read: {} });
  const cut: Turn = {
    events: [
      { think: 'long' },
      { text: 'I look.' },
      { raw_tool_call: { name: 'notes', args: '{"op":"read"}' } },
      { stop: 'length' },
    ],
  };
  const x = await loopLab(t, [cut, says('Without it, then.')], { tools: [notes] });
  x.policy.allow('notes.read');
  const thread = x.thread();
  const run = await x.ask(thread, 'hello');
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.equal(notes.ran.length, 0);
  assert.ok(!x.script.seen[1]?.blocks.some((b) => b.type === 'tool_call' || b.state !== undefined));
});

test('client.window: with the first model cooling off, the limits are those of the one that is asked', async (t) => {
  const counts = { tokensPerByte: 1 / 3.5 };
  const small: ScriptModel = { ...MAIN, ...counts, provider: 'small', contextTokens: 30_000 };
  const x = await loopLab(t, [], {
    models: [{ ...MAIN, ...counts }, small, { ...BACKGROUND, ...counts }],
  });
  x.allow('work', 'small', { main: 'primary' });
  const thread = x.thread();
  for (let n = 0; n < 3; n++) {
    x.script.add(says(`answer ${n}`));
    await x.ask(thread, filler(7_000, `q${n}`));
  }
  // Far under the 40,000 of the first model, and over 70 percent of what the second can take.
  x.script.add(
    { expect: { provider: 'fake' }, events: [{ error: { code: 'provider_quota' } }] },
    { expect: { provider: 'small' }, events: [{ text: 'from the small one' }, { stop: 'end' }] },
  );
  await x.ask(x.thread(), 'who is there?');
  // The background model has the same sign-in, so the second provider writes the log too.
  x.script.add({ expect: { provider: 'small' }, events: [{ text: '## Goal' }, { stop: 'end' }] });
  x.script.add({ expect: { provider: 'small' }, events: [{ text: 'done' }, { stop: 'end' }] });
  const run = await x.ask(thread, 'and now?');
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );
});

test('client.window: when no allowed model has the room, the context is compacted once and asked again', async (t) => {
  const x = await loopLab(t, []);
  const thread = x.thread();
  for (let n = 0; n < 3; n++) {
    x.script.add(says(`answer ${n}`));
    await x.ask(thread, filler(7_000, `q${n}`));
  }
  const none = (req: ModelRequest): ModelEvent[] => [
    {
      ...{ type: 'error', code: 'context_too_long', retryable: false, hadOutput: false, detail: 'no room' },
      skipped: req.chain.map((ref) => ({ ref, why: 'unsupported', detail: 'it has not the room' })),
    },
  ];
  const first = x.script.seen.length;
  const seen = watch(x, { instead: (req, n) => (n === 1 ? none(req) : null) });
  x.script.add(says('## Goal'), says('done'));
  const run = await x.ask(thread, 'and now?');
  x.script.check();
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
  assert.equal(x.script.seen.length - first, 2);
  assert.equal(x.sessions(thread).at(-1)?.['reason'], 'compaction');
  // A second time it is the end, in words that the owner can read.
  const always = watch(x, { instead: none });
  const ended = await x.ask(thread, 'and again?');
  assert.deepEqual([x.run(ended).state, reasonOf(x, ended)], ['failed', 'context_too_long']);
  assert.ok(always.opened <= 5 && seen.closed === 3);
  assert.match(x.messages(thread).at(-1)?.text ?? '', /could not be finished/);
});
