import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Run } from '../../src/engine/types.ts';
import { plainText } from '../../src/runtime/history.ts';
import { runtimes } from '../../src/runtime/runtimes.ts';
import type { AgentRuntime, RuntimeEvent, TurnInput } from '../../src/runtime/types.ts';
import type { Tool } from '../../src/tools/types.ts';
import { until } from './engine-start.ts';
import type { LoopTest } from './loop-lab.ts';
import { type FakeTool, fakeTool, words } from './tool-start.ts';

/** What the model behind a runtime does at one request, whatever its format. */
export interface Answer {
  text?: string;
  /** It says nothing for so long, after its text. */
  silentMs?: number;
  calls?: { name: string; args: JsonObject }[];
  /** It cannot be reached. */
  fails?: true;
}
/** What a runtime needs to be put to the test: a daemon that uses it for the owner's runs, and its model. */
export interface RuntimeLab {
  x: LoopTest;
  /** What the model does at its next requests, in order. */
  answer(...a: Answer[]): void;
  /** Everything that the model was given, one text for each request. */
  seen(): string[];
}
export type OpenLab = (t: TestContext, tools: Tool[]) => Promise<RuntimeLab>;

interface Turn {
  runId: string;
  events: RuntimeEvent[];
  /** How often what came was marked as read. */
  taken: number;
  /** The ids of the calls that went to the executor. */
  called: string[];
  steered: string[];
}

/** Notes what goes into each runtime of a lane and what comes out. */
function recorded(t: TestContext, lane: Run['lane']): Turn[] {
  const turns: Turn[] = [];
  const get = runtimes.get.bind(runtimes);
  t.after(() => void (runtimes.get = get));
  runtimes.get = (l) => {
    const make = get(l);
    if (l !== lane || make === undefined) return make;
    return () => watched(make(), turns);
  };
  return turns;
}
function watched(inner: AgentRuntime, turns: Turn[]): AgentRuntime {
  let turn: Turn | undefined;
  const called: string[] = [];
  return {
    start: (spec) =>
      inner.start({
        ...spec,
        tools: {
          describe: (c) => spec.tools.describe(c),
          resume: (ctx, o) => spec.tools.resume(ctx, o),
          call: (c, ctx) => {
            called.push(c.id);
            return spec.tools.call(c, ctx);
          },
        },
      }),
    async *send(input: TurnInput) {
      const mine: Turn = { runId: input.runId, events: [], taken: 0, called, steered: [] };
      turn = mine;
      turns.push(mine);
      const take: TurnInput['take'] = (tx) => {
        mine.taken += 1;
        input.take(tx);
      };
      for await (const e of inner.send({ ...input, take })) {
        mine.events.push(e);
        yield e;
      }
    },
    steer: (parts) => {
      turn?.steered.push(plainText(parts.map((p) => p.block)));
      inner.steer(parts);
    },
    interrupt: () => {
      inner.interrupt();
    },
    stop: () => inner.stop(),
  };
}

/** What holds for the events of every turn (07-contracts, section 7). */
function lawful(turn: Turn): void {
  const { events } = turn;
  const what = JSON.stringify(events);
  const isEnd = (e: RuntimeEvent): boolean => e.type === 'done' || e.type === 'waiting';
  assert.equal(events.filter(isEnd).length, 1, `one end: ${what}`);
  const last = events.at(-1);
  assert.ok(last !== undefined && isEnd(last), `the end is the last event: ${what}`);
  const cut = last.type === 'done' && last.reason !== 'end';
  let open = 0;
  let isOpen = false;
  const working = new Set<string>();
  for (const e of events) {
    if (e.type === 'text') {
      assert.equal(e.index, open, `blocks come one after the other: ${what}`);
      isOpen = !e.done;
      if (e.done) open += 1;
    } else if (e.type === 'answer' || e.type === 'restart') {
      if (e.type === 'answer' && !cut) assert.ok(!isOpen, `each block is closed: ${what}`);
      open = 0;
      isOpen = false;
    } else if (e.type === 'tool') {
      if (e.phase === 'started') working.add(e.callId);
      else assert.ok(working.delete(e.callId), `it ended before it began: ${what}`);
      assert.ok(turn.called.includes(e.callId) || e.phase === 'started', `past the executor: ${what}`);
    }
  }
  if (!cut) assert.deepEqual([...working], [], `each call has ended: ${what}`);
}

/** The tests that any `AgentRuntime` passes, through the daemon and with a model of its own. */
export function runtimeContract(lane: Run['lane'], open: OpenLab): void {
  interface Started extends RuntimeLab {
    turns: Turn[];
    desk: FakeTool;
    thread: string;
  }
  async function begin(t: TestContext): Promise<Started> {
    const desk = fakeTool(
      'desk',
      {
        read: {
          does: async (_, ctx) => {
            await new Promise<void>((resolve) => ctx.clock.setTimer(1_000, resolve));
            return words('the lamp is blue');
          },
        },
        send: { effect: 'external_effect', does: () => words('it was sent') },
      },
      { summary: () => 'Looking at the desk' },
    );
    const lab = await open(t, [desk]);
    lab.x.policy.allow('desk.read');
    return { ...lab, desk, turns: recorded(t, lane), thread: lab.x.thread() };
  }
  /** Lets time go on until something is so. */
  const soon = async ({ x }: Started, what: string, fn: () => boolean): Promise<void> => {
    for (let i = 0; i < 400; i++) {
      if (fn()) return;
      await x.clock.advance(100);
    }
    throw new Error(`it never happened: ${what} ${x.f.lines.slice(-6).join('')}`);
  };
  const over = (l: Started, run: string): Promise<void> =>
    soon(l, 'the run ends', () => !['queued', 'running', 'needs_owner'].includes(l.x.run(run).state));
  const shown = (l: Started): string[] =>
    l.x
      .messages(l.thread)
      .filter((m) => m.role === 'bot')
      .map((m) => m.text);
  const times = (text: string | undefined, part: string): number => (text ?? '').split(part).length - 1;
  const read = { name: 'desk', args: { op: 'read' } };
  const send = { name: 'desk', args: { op: 'send', text: 'hello' } };
  const it = (what: string, fn: (l: Started) => Promise<void>): void => {
    test(`contract.${lane}: ${what}`, async (t) => {
      const l = await begin(t);
      await fn(l);
      for (const turn of l.turns) lawful(turn);
      const calls = new Set(l.turns.flatMap((x) => x.called)).size;
      assert.ok(l.desk.ran.length <= calls, 'every tool ran through the executor');
    });
  };

  it('an answer is told in pieces, kept once and paid for, and the words of the owner are marked as read', async (l) => {
    l.answer({ text: 'Good morning.' });
    const run = l.x.say(l.thread, 'hello');
    await over(l, run);
    assert.equal(l.x.run(run).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
    assert.deepEqual(shown(l), ['Good morning.']);
    assert.equal(l.turns.length, 1);
    const [turn] = l.turns;
    assert.ok((turn?.taken ?? 0) >= 1);
    const text = turn?.events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    assert.equal(text, 'Good morning.');
    assert.equal(turn?.events.filter((e) => e.type === 'usage').length, l.seen().length);
    const paid = l.x.store.readTx((r) => r.prepare('SELECT id FROM usage WHERE run_id = ?').all([run]));
    assert.equal(paid.length, l.seen().length);
    assert.equal(times(l.seen()[0], 'hello'), 1);
  });

  it('a tool runs through the executor, and its result reaches the model', async (l) => {
    l.answer({ text: 'I look.', calls: [read] }, { text: 'It is blue.' });
    const run = l.x.say(l.thread, 'which lamp?');
    await over(l, run);
    assert.equal(l.x.run(run).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
    assert.equal(l.desk.ran.length, 1);
    assert.equal(times(l.seen().at(-1), 'the lamp is blue'), 1);
    const told = l.turns.flatMap((x) => x.events).filter((e) => e.type === 'tool');
    assert.deepEqual(
      told.map((e) => [e.phase, e.summary]),
      [
        ['started', 'Looking at the desk'],
        ['finished', 'Looking at the desk'],
      ],
    );
  });

  it('a later turn knows what was said before, each thing once', async (l) => {
    l.answer({ text: 'Noted: seven.' }, { text: 'Seven.' });
    await over(l, l.x.say(l.thread, 'remember the number seven-7'));
    await over(l, l.x.say(l.thread, 'which one was it?'));
    const last = l.seen().at(-1);
    for (const part of ['seven-7', 'Noted: seven.', 'which one was it?'])
      assert.equal(times(last, part), 1, part);
  });

  it('words that come while a tool works are read once, in the same run', async (l) => {
    l.answer({ calls: [read] }, { text: 'As you say.' });
    const run = l.x.say(l.thread, 'which lamp?');
    await until('the tool works', () => l.desk.ran.length === 1);
    assert.equal(l.x.say(l.thread, 'the green one'), run);
    await over(l, run);
    assert.equal(l.x.run(run).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
    assert.equal(times(l.seen().at(-1), 'the green one'), 1);
    assert.deepEqual(
      l.turns.flatMap((x) => x.steered),
      ['the green one'],
    );
  });

  for (const [when, first] of [
    ['its words', { text: 'It began', silentMs: 60_000 }],
    ['a tool', { calls: [read] }],
  ] as [string, Answer][])
    it(`a stop during ${when} ends the turn within a second, and the next one goes on from there`, async (l) => {
      l.answer(first);
      const run = l.x.say(l.thread, 'a long story');
      await until('it is at work', () => l.x.deltas.length > 0 || l.desk.ran.length > 0);
      const at = l.x.clock.now();
      l.x.e.cancel(run, 'owner');
      await l.x.settled(run);
      assert.ok(l.x.clock.now() - at < 1_000);
      assert.equal(l.x.run(run).state, 'cancelled');
      const end = l.turns.at(-1)?.events.at(-1);
      assert.ok(end?.type === 'done' && end.reason === 'interrupted');
      l.answer({ text: 'Here I am.' });
      const next = l.x.say(l.thread, 'and now?');
      await over(l, next);
      assert.equal(l.x.run(next).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
      assert.equal(times(l.seen().at(-1), 'a long story'), 1);
    });

  for (const crash of [false, true])
    it(`a call that needs the owner waits${crash ? ', also through a crash,' : ''} and runs once after the approval`, async (l) => {
      l.answer({ calls: [send] });
      const run = l.x.say(l.thread, 'send it');
      await l.x.settled(run);
      assert.deepEqual([l.x.run(run).state, l.x.run(run).needs], ['needs_owner', 'approval']);
      const waiting = l.turns.at(-1)?.events.at(-1);
      assert.ok(waiting?.type === 'waiting' && waiting.ref === waiting.stepId);
      assert.equal(l.desk.ran.length, 0);
      if (crash) await l.x.crash();
      l.answer({ text: 'It is on its way.' });
      const [action] = l.x.store.readTx((r) => r.prepare('SELECT id FROM actions').all([]));
      l.x.approve(String(action?.['id']));
      await over(l, run);
      assert.equal(l.x.run(run).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
      assert.equal(l.desk.ran.length, 1);
      assert.equal(times(l.seen().at(-1), 'it was sent'), 1);
      assert.equal(times(l.seen().at(-1), 'send it'), 1);
    });

  it('a crash in the middle of an answer loses no message and shows none twice', async (l) => {
    l.answer({ text: 'It began', silentMs: 60_000 });
    const run = l.x.say(l.thread, 'a long story');
    await until('it speaks', () => l.x.deltas.length > 0);
    // The turn of a process that is gone has no end.
    l.turns.length = 0;
    l.answer({ text: 'Once upon a time.' });
    await l.x.crash();
    await over(l, run);
    l.turns.splice(0, l.turns.length - 1);
    assert.equal(l.x.run(run).state, 'succeeded', l.x.f.lines.slice(-6).join(''));
    assert.equal(times(l.seen().at(-1), 'a long story'), 1);
    assert.deepEqual(shown(l), ['Once upon a time.']);
  });

  it('a model that cannot be reached ends the run with a code and a sentence written by code', async (l) => {
    l.answer(...Array.from({ length: 12 }, (): Answer => ({ fails: true })));
    const run = l.x.say(l.thread, 'hello');
    await over(l, run);
    assert.equal(l.x.run(run).state, 'failed');
    const end = l.turns.at(-1)?.events.at(-1);
    assert.ok(end?.type === 'done' && end.reason === 'error' && end.error !== undefined);
    assert.deepEqual(shown(l), []);
    assert.match(l.x.messages(l.thread).at(-1)?.text ?? '', /^This could not be finished/);
  });

  it('nobody who may not see the conversation is asked', async (l) => {
    const spaces = l.x.store.readTx((r) =>
      r.prepare("SELECT key FROM policy_items WHERE kind = 'provider_entry'").all([]),
    );
    l.x.tx((tx) => tx.prepare("DELETE FROM policy_items WHERE kind = 'provider_entry'").run([]));
    assert.ok(spaces.length > 0);
    const run = l.x.say(l.thread, 'hello');
    await over(l, run);
    assert.equal(l.x.run(run).state, 'failed');
    assert.deepEqual(l.seen(), []);
  });
}
