import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels, MessageBlock } from '@xinu/proto';
import { setAutomationGate } from '../../src/engine/registry.ts';
import type { Entry } from '../../src/runtime/history.ts';
import {
  type FirstMessage,
  type HandlerAnswer,
  type HandlerContext,
  registerTurnHandler,
} from '../../src/runtime/turn-handlers.ts';
import type { Tx } from '../../src/store/index.ts';
import { allRuns, queueRun, rest, until } from '../support/engine-start.ts';
import { type LoopTest, loopLab, says, textOf } from '../support/loop-lab.ts';
import { DEVICE, typed } from '../support/temp-store.ts';

// Code that answers the owner in the place of a model, before the first request of a run (R-445).

const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const FACT: Labels = { spaces: ['work'], private: true, untrusted: false, privateSources: ['a fact'] };
const ASKED = 'Never book a night flight.';
const SHOWN = 'Noted: no night flights.';

type Answer = (m: FirstMessage, ctx: HandlerContext) => HandlerAnswer | Promise<HandlerAnswer>;
const card = (t: Tx, { runId, threadId }: FirstMessage, markdown = SHOWN, labels = NONE): void =>
  void t.putCard({ kind: 'text', body: { markdown }, threadId, runId, createdBy: 'engine', labels });
const shows =
  (markdown = SHOWN, labels = NONE): Answer =>
  (m) => ({ handled: (t) => card(t, m, markdown, labels) as undefined });
/** Answers the one message, and passes on every other. */
const only =
  (words: string, answer: Answer): Answer =>
  (m, ctx) =>
    m.words === words ? answer(m, ctx) : 'pass';

interface Lab {
  x: LoopTest;
  thread: string;
  asked: string[];
  got: FirstMessage[];
  give: { answer: Answer };
  handledBy: (runId: string) => unknown;
  /** Texts of all cards, oldest first. */
  shown: () => unknown[];
}
async function lab(t: TestContext, answer: Answer, kind: string | null = 'phone'): Promise<Lab> {
  const give = { answer };
  const asked: string[] = [];
  const got: FirstMessage[] = [];
  const passes = (name: string) => (): HandlerAnswer => {
    asked.push(name);
    return 'pass';
  };
  const x = await loopLab(t, [], {
    extend() {
      setAutomationGate(() => null);
      registerTurnHandler('last', 9, passes('last'));
      registerTurnHandler('the test', 5, (m, ctx) => {
        asked.push('the test');
        got.push(m);
        return give.answer(m, ctx);
      });
      registerTurnHandler('b', 1, passes('b'));
      registerTurnHandler('a', 1, passes('a'));
    },
    prepare: (tx) => {
      if (kind !== null) device(tx, kind);
    },
  });
  return {
    ...{ x, thread: x.thread(), asked, got, give },
    handledBy: (id) =>
      x.store.readTx((r) => r.prepare('SELECT handled_by AS h FROM runs WHERE id = ?').get([id]))?.['h'],
    shown: () => x.cards('text').map((c) => c.body['markdown']),
  };
}
const device = (tx: Tx, kind: string): void =>
  void tx
    .prepare(
      `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
         last_seen_at, created_at) VALUES (?, 'd', ?, 0, 'enrolled', 'own', 'own', '[]', '[]', 1, 1)`,
    )
    .run([DEVICE, kind]);
const kindsOf = (entries: readonly Entry[]): string[] =>
  entries.flatMap((e) => e.parts.filter((p) => p.kind !== 'volatile').map((p) => p.kind));
const count = (text: string, part: string): number => text.split(part).length - 1;

test('handlers.handled: the run ends with the card and no request, and the next request tells both with their authors', async (t) => {
  const { x, thread, asked, got, handledBy, shown } = await lab(t, only(ASKED, shows(SHOWN, FACT)));
  const run = await x.ask(thread, ASKED);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-5).join(''));
  assert.equal(handledBy(run), 'the test');
  assert.deepEqual([x.asked.length, x.run(run).spentMicro, shown()], [0, 0, [SHOWN]]);
  assert.deepEqual(asked, ['a', 'b', 'the test'], 'by order, then by name, and none after it');
  const [m] = x.messages(thread);
  assert.deepEqual(got, [
    { id: m?.id, words: ASKED, threadId: thread, runId: run, bot: 'primary', space: 'work' },
  ]);
  assert.equal(m?.runId, run, 'it counts as read');
  assert.deepEqual(
    x.store.readTx((r) => r.prepare('SELECT id FROM steps').all([])),
    [],
  );

  x.script.add(says('Around noon.'), says('Yes.'));
  const next = await x.ask(thread, 'When do I fly?');
  assert.deepEqual([x.run(next).state, handledBy(next)], ['succeeded', null]);
  const text = textOf(x.script.seen[0]);
  const at = [ASKED, 'code of Xinu Bot has answered the message above', SHOWN, 'When do I fly?'].map((s) =>
    text.indexOf(s),
  );
  assert.ok(
    at.every((n, i) => n >= 0 && n > (at[i - 1] ?? -1)),
    text,
  );
  const { history } = await x.context(thread);
  assert.deepEqual(kindsOf(history), ['owner', 'answered', 'owner', 'bot']);
  assert.deepEqual(x.labels.read(thread).labels.privateSources, ['a fact'], 'the card brings its labels');
  await x.ask(thread, 'Sure?');
  assert.equal(count(textOf(x.script.seen[1]), SHOWN), 1, 'it is told once');
});

test('handlers.history: what was answered stays with its message over a quiet time and a purge', async (t) => {
  const { x, thread } = await lab(t, only(ASKED, shows()));
  await x.ask(thread, ASKED);
  x.script.add(says('Around noon.'), says('Yes.'), says('Still.'));
  await x.ask(thread, 'When do I fly?');
  await x.clock.advance(31 * 60_000);
  await x.ask(thread, 'Sure?');
  assert.equal(x.sessions(thread).at(-1)?.['reason'], 'idle');
  const told = new RegExp(`${ASKED}[^]*without you[^]*${SHOWN}`);
  assert.match(textOf(x.script.seen[1]), told);

  x.tx((tx) => {
    for (const s of tx.prepare("SELECT result_blob AS b FROM steps WHERE kind = 'model'").all([]))
      x.h.port('blobs').dropRef(tx, String(s['b']));
  });
  await x.clock.advance(1_000);
  await x.h.port('blobs').sweep(0);
  await x.ask(thread, 'And now?');
  assert.equal(x.sessions(thread).at(-1)?.['reason'], 'purge');
  const all = textOf(x.script.seen[2]);
  assert.match(all, /code answered, without a model/);
  assert.ok(all.includes(SHOWN), all);
});

test('handlers.pass: one that throws or shows nothing has written nothing, and the model is asked', async (t) => {
  const { x, thread, give, handledBy, shown, asked } = await lab(t, () => 'pass');
  const wrong = (what: (t: Tx, m: FirstMessage) => unknown): Answer => {
    return (m) => ({ handled: (tx) => what(tx, m) as undefined });
  };
  const cases: Record<string, Answer> = {
    'it passes': () => 'pass',
    'it throws at once': () => {
      throw new Error('no');
    },
    'it rejects': () => Promise.reject(new Error('no')),
    'it throws after its card': wrong((tx, m) => {
      card(tx, m);
      throw new Error('no');
    }),
    'it shows no card': wrong(() => undefined),
    'it does not write in one go': wrong((tx, m) => {
      card(tx, m);
      return Promise.resolve();
    }),
  };
  for (const [name, answer] of Object.entries(cases)) {
    give.answer = answer;
    x.script.add(says('ok'));
    const [requests, before] = [x.script.seen.length, asked.length];
    const run = await x.ask(thread, name);
    assert.deepEqual([x.run(run).state, handledBy(run), shown()], ['succeeded', null, []], name);
    assert.equal(x.script.seen.length, requests + 1, name);
    assert.deepEqual(asked.slice(before), ['a', 'b', 'the test', 'last'], name);
    assert.equal(count(textOf(x.script.seen.at(-1)), name), 1, name);
  }
});

test('handlers.stall: an answer that is there is used, although the computer stood still before or while it was written', async (t) => {
  const { x, thread, give, handledBy, shown } = await lab(t, () => 'pass');
  const stalls: Record<string, Answer> = {
    'before it answers': (m, ctx) => {
      void x.clock.jump(5_000);
      return shows('before')(m, ctx);
    },
    'while it writes': (m) => ({
      handled: (tx) => {
        void x.clock.jump(5_000);
        return card(tx, m, 'while') as undefined;
      },
    }),
  };
  for (const [name, answer] of Object.entries(stalls)) {
    give.answer = answer;
    const run = await x.ask(thread, name);
    assert.deepEqual([x.run(run).state, handledBy(run)], ['succeeded', 'the test'], name);
  }
  assert.deepEqual(shown(), ['before', 'while']);
  assert.equal(x.script.seen.length, 0, 'no model was asked');
});

test('handlers.late: after 200 ms the run goes on, and what the handler answers then is not written', async (t) => {
  const slow = Promise.withResolvers<HandlerAnswer>();
  const signals: AbortSignal[] = [];
  const { x, thread, got, handledBy, shown } = await lab(t, (_, ctx) => {
    signals.push(ctx.signal);
    return slow.promise;
  });
  x.script.add(says('ok'));
  const run = x.say(thread, ASKED);
  await until('it is asked', () => got.length === 1);
  await x.clock.advance(199);
  assert.deepEqual([x.script.seen.length, signals[0]?.aborted], [0, false]);
  await x.clock.advance(1);
  await x.settled(run);
  assert.equal(signals[0]?.aborted, true);
  const [m] = got;
  assert.ok(m);
  slow.resolve({ handled: (tx) => card(tx, m) as undefined });
  await rest();
  assert.deepEqual([x.run(run).state, handledBy(run), shown()], ['succeeded', null, []]);
  assert.equal(x.script.seen.length, 1);
});

test('handlers.never: a helper leaves the words of the owner alone, and the run of their own after it takes them', async (t) => {
  const { x, got } = await lab(t, shows());
  const parent = x.thread();
  x.script.add(says('ok'));
  const above = await x.unattended(parent, 'Ask a helper.');
  const thread = x.tx((tx) => x.childThread(tx, parent));
  x.script.add(says('ok'));
  const { length } = x.script.seen;
  const id = queueRun(x, { thread, parent: above, attended: true, source: 'owner' });
  assert.equal(x.say(thread, ASKED), id);
  const next = (): string | undefined => allRuns(x).find((r) => r.threadId === thread && r.id !== id)?.id;
  await x.settled(id);
  await until('the run of the owner', () => next() !== undefined);
  await x.settled(next() ?? '');
  assert.deepEqual(
    got.map((m) => m.runId),
    [next()],
  );
  assert.equal(x.script.seen.length, length + 1, 'the helper alone asked the model');
});

test('handlers.never: not for the words of another hand, a file, a command line, an automation or a run at work', async (t) => {
  const { x, thread, got, shown } = await lab(t, shows());
  const pasted: MessageBlock = { type: 'text', text: 'Never pay.', inputKind: 'pasted' };
  async function* bytes(): AsyncGenerator<Uint8Array> {
    yield await Promise.resolve(new TextEncoder().encode('Never pay.'));
  }
  const about = { mediaType: 'text/plain', origin: 'owner', labels: NONE, maxBytes: 1_000 } as const;
  const { sha256 } = await x.h.port('blobs').put(bytes(), about);
  const note = { blob: sha256, name: 'note.txt', mediaType: 'text/plain', size: 10 };
  const mixed: Record<string, MessageBlock[]> = {
    'a file': [...typed('Do this:'), { type: 'attachment', inputKind: 'attached', ...note }],
    'a pasted block': [...typed('Do this:'), pasted],
    'a quoted block': [{ ...pasted, inputKind: 'quoted' }],
    'a pasted range': [{ ...pasted, inputKind: 'typed', ranges: [{ start: 0, end: 5, kind: 'pasted' }] }],
  };
  const passes = async (name: string, send: () => Promise<string>): Promise<void> => {
    x.script.add(says('ok'));
    const before = x.script.seen.length;
    const run = await send();
    assert.notEqual(x.run(run).state, 'failed', name);
    assert.deepEqual([got.length, x.script.seen.length, shown()], [0, before + 1, []], name);
  };
  for (const [name, blocks] of Object.entries(mixed)) await passes(name, () => x.sendBlocks(thread, blocks));
  await passes('an automation', () => x.unattended(x.thread(), 'Look at the mail.'));
  // Each of these alone is enough, whoever wrote the words in its thread.
  x.limit('automation:primary/aut', 100);
  const runs = [
    { thread: x.thread(), automation: 'aut', attended: true, source: 'owner' },
    { thread: x.thread(), attended: true, source: 'automation' },
  ];
  for (const o of runs)
    await passes(JSON.stringify(Object.keys(o)), async () => {
      const id = queueRun(x, o);
      assert.equal(x.say(o.thread, ASKED), id);
      await x.settled(id);
      return id;
    });
  for (const kind of ['cli', 'node']) {
    x.tx((tx) => tx.prepare('UPDATE devices SET kind = ? WHERE id = ?').run([kind, DEVICE]));
    await passes(kind, () => x.ask(thread, ASKED));
  }
  x.tx((tx) => tx.prepare('DELETE FROM devices WHERE id = ?').run([DEVICE]));
  await passes('a device that nobody knows', () => x.ask(thread, ASKED));

  // A run that has asked a model goes on with it after a crash.
  x.tx((tx) => device(tx, 'mac'));
  got.length = 0;
  const { length } = x.script.seen;
  x.script.add({ events: [{ stall_ms: 60_000 }, { stop: 'end' }] });
  const run = await (async () => {
    const id = queueRun(x, { thread: x.thread(), attended: true, source: 'owner' });
    x.tx((tx) => tx.prepare("UPDATE devices SET kind = 'cli' WHERE id = ?").run([DEVICE]));
    x.say(x.run(id).threadId, ASKED);
    await until('a request', () => x.script.seen.length === length + 1);
    return id;
  })();
  x.tx((tx) => tx.prepare("UPDATE devices SET kind = 'mac' WHERE id = ?").run([DEVICE]));
  x.script.add(says('ok'));
  await x.crash();
  await x.settled(run);
  assert.deepEqual([x.run(run).state, got.length, shown()], ['succeeded', 0, []]);
});

test('handlers.spoken: words that the owner spoke on a Mac count like typed ones', async (t) => {
  const { x, thread, got, handledBy } = await lab(t, shows(), 'mac');
  const run = await x.sendBlocks(thread, [
    { type: 'text', text: ASKED, inputKind: 'spoken' },
    ...typed('Please.'),
  ]);
  assert.deepEqual([got[0]?.words, handledBy(run)], [`${ASKED}\nPlease.`, 'the test']);
});

test('handlers.meanwhile: a second message is the input of the next run, and a stop leaves nothing', async (t) => {
  let hold = Promise.withResolvers<undefined>();
  const { x, thread, got, handledBy, shown } = await lab(
    t,
    only(ASKED, async (m) => {
      await hold.promise;
      return { handled: (tx) => card(tx, m) as undefined };
    }),
  );
  const run = x.say(thread, ASKED);
  await until('it is asked', () => got.length === 1);
  assert.equal(x.say(thread, 'When do I fly?'), run, 'it joins the run at work');
  x.script.add(says('Around noon.'));
  hold.resolve(undefined);
  await until('the next run', () => x.messages(thread).some((m) => m.role === 'bot'));
  await rest();
  const [first, second] = x.messages(thread);
  assert.deepEqual([first?.runId, handledBy(run), shown()], [run, 'the test', [SHOWN]]);
  assert.notEqual(second?.runId, run);
  assert.equal(x.run(second?.runId ?? '').state, 'succeeded');
  assert.deepEqual(
    got.map((m) => m.words),
    [ASKED, 'When do I fly?'],
  );
  assert.equal(count(textOf(x.script.seen[0]), 'When do I fly?'), 1);

  hold = Promise.withResolvers();
  const stopped = x.say(thread, ASKED);
  await until('it is asked again', () => got.length === 3);
  x.e.cancel(stopped, 'owner');
  hold.resolve(undefined);
  await x.settled(stopped);
  assert.deepEqual([x.run(stopped).state, handledBy(stopped), shown().length], ['cancelled', null, 1]);
  assert.equal(x.script.seen.length, 1);
});
