import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import type { RunContext } from '../../src/engine/types.ts';
import type { BotCards, ToolWait } from '../../src/tools/types.ts';
import { atWork, rest, until } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { DEVICE } from '../support/temp-store.ts';
import { type ToolTest, fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

const MAIL: Labels = { spaces: ['work'], private: true, untrusted: true, privateSources: ['acc_1'] };
const CHILD: ToolWait = { needs: 'child', expiresAt: 9e12 };
const EFFECTS = ['read', 'internal_write', 'external_effect'] as const;
const actions = (x: ToolTest): string[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT state FROM actions ORDER BY id')
      .all([])
      .map((a) => String(a['state'])),
  );
const start = async (t: TestContext, ...tools: Parameters<typeof toolStart>[1]): Promise<ToolTest> => {
  const x = await toolStart(t, tools);
  x.policy.usual = decision('allow');
  return x;
};

test('executor.gate: what a call that waits has brought is labelled, cleaned and kept like any result', async (t) => {
  for (const effect of EFFECTS) {
    const ask = {
      ...{ effect, waits: true as const, labels: 'per_result' as const },
      does: () =>
        words('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', { wait: CHILD, labels: MAIL }),
    };
    const x = await start(t, fakeTool('desk', { ask }));
    const w = await atWork(x);
    const r = await x.call(w.ctx, 'desk', { op: 'ask' });
    assert.equal(r.wait?.needs, 'child', effect);
    assert.doesNotMatch(textIn(r), /abcdefghijkl/, effect);
    const [step] = x.steps(w.run.id);
    for (const l of [r.labels, step?.labels, x.labels.read(w.run.threadId).labels])
      assert.deepEqual(l, MAIL, effect);
    await w.end();
  }
});

test('executor.gate: a read that may wait runs alone, and one that never said so does not wait', async (t) => {
  const open = Promise.withResolvers<void>();
  const desk = fakeTool('desk', {
    ask: {
      waits: true,
      does: async () => {
        await open.promise;
        return words('a helper works on it', { wait: CHILD });
      },
    },
    sly: { labels: 'per_result', does: () => words('seen', { wait: CHILD, labels: MAIL }) },
    read: {},
    keep: { effect: 'internal_write' },
  });
  const x = await start(t, desk);
  const w = await atWork(x);
  const all = Promise.all(['ask', 'read', 'keep'].map((op) => x.call(w.ctx, 'desk', { op })));
  await rest();
  open.resolve();
  const [first, ...later] = await all;
  assert.equal(first?.wait?.needs, 'child');
  for (const r of later) assert.match(textIn(r), /^not started/);
  assert.deepEqual(
    desk.ran.map((r) => r.op),
    ['ask'],
  );
  await w.end();

  const y = await atWork(x);
  const got = await Promise.all(['sly', 'read', 'keep'].map((op) => x.call(y.ctx, 'desk', { op })));
  assert.equal(got[0]?.wait, undefined);
  assert.match(textIn(got[0] ?? words('')), /seen[^]*cannot wait/);
  assert.deepEqual(got[0]?.labels, MAIL);
  assert.deepEqual(
    x.steps(y.run.id).map((s) => s.status),
    ['done', 'done', 'done'],
  );
  assert.deepEqual(await x.executor.resume(y.ctx), []);
  await y.end();
});

test('executor.gate: whatever ends a wait goes to the tool that asked for it, once', async (t) => {
  const waits: [ToolWait, 'limit' | 'decision' | 'child'][] = [
    [{ needs: 'limit', expiresAt: 9e12 }, 'limit'],
    [{ needs: 'approval', expiresAt: 9e12 }, 'decision'],
    [CHILD, 'child'],
  ];
  for (const effect of EFFECTS)
    for (const [wait, by] of waits)
      for (const own of [true, false]) {
        const desk = fakeTool('desk', { ask: { effect, waits: true, does: () => words('', { wait }) } });
        if (own) desk.resume = (_op, _args, _ctx, end) => Promise.resolve(words(`it goes on: ${end.by}`));
        const x = await start(t, desk);
        const w = await atWork(x);
        await x.call(w.ctx, 'desk', { op: 'ask' });
        const ref = x.steps(w.run.id)[0]?.id ?? '';
        const what = `${effect} ${by}`;
        // A crash is no end of it.
        const [still] = await x.executor.resume({ ...w.ctx, resumed: { ref: '', by: 'crash' } });
        assert.deepEqual(still?.result.wait, wait, what);
        const ended = await x.executor.resume({ ...w.ctx, resumed: { ref, by } });
        assert.equal(ended.length, 1, what);
        assert.equal(ended[0]?.result.wait, undefined, what);
        assert.match(
          textIn(ended[0]?.result ?? words('')),
          own ? /^it goes on: / : /the wait has ended/,
          what,
        );
        assert.deepEqual(await x.executor.resume(w.ctx), [], what);
        assert.equal(desk.ran.length, 1, what);
        await w.end();
      }
});

test('executor.gate: the wait of an effect is in its step before the receipt, and only a receipt makes it count', async (t) => {
  const does = (): ReturnType<typeof words> => words('it is on its way', { wait: CHILD });
  const x = await start(t, fakeTool('desk', { send: { effect: 'external_effect', does } }));
  const w = await atWork(x);
  const seen: unknown[] = [];
  t.after(() => watchFaults(null));
  watchFaults(async (p) => {
    if (p !== 'before_receipt_commit' && p !== 'after_receipt_commit') return;
    const blob = x.steps(w.run.id)[0]?.blob ?? '';
    seen.push([p, actions(x)[0], (await x.stored(blob)).wait?.needs]);
    // Somebody who takes the run over right now.
    if (p === 'before_receipt_commit') return;
    const [r] = await x.executor.resume({ ...w.ctx, resumed: { ref: '', by: 'crash' } });
    seen.push(r?.result.wait?.needs);
  });
  await x.call(w.ctx, 'desk', { op: 'send' });
  assert.deepEqual(seen, [
    ['before_receipt_commit', 'dispatched', 'child'],
    ['after_receipt_commit', 'confirmed', 'child'],
    'child',
  ]);
  watchFaults(null);
  // Without one the row alone says what is known, and nothing waits.
  x.tx((tx) =>
    tx.prepare("UPDATE actions SET state = 'failed', state_reason = 'lookup', receipt = NULL").run([]),
  );
  const [r] = await x.executor.resume({ ...w.ctx, resumed: { ref: '', by: 'crash' } });
  assert.equal(r?.result.wait, undefined);
  assert.equal(r?.result.code, 'tool_failed');
  await w.end();
});

test('executor.deadline: the proposal and the question to the owner count in the time of the operation', async (t) => {
  const desk = fakeTool('desk', { send: { effect: 'external_effect', timeoutMs: 2_000 } });
  const x = await start(t, desk);
  const w = await atWork(x);
  const { effects } = w.ctx;
  const slow: RunContext = {
    ...w.ctx,
    effects: {
      ...effects,
      propose: async (a) => {
        const action = await effects.propose(a);
        await x.clock.advance(3_000);
        return action;
      },
    },
  };
  const late = await x.call(slow, 'desk', { op: 'send' });
  assert.equal(late.code, 'timeout');
  assert.match(textIn(late), /nothing was done/, 'the model may make the call again');
  assert.equal(desk.ran.length, 0, 'nothing starts after its time');
  await rest();
  assert.deepEqual(actions(x), ['superseded'], 'and nothing stays open that nobody has seen');

  x.policy.usual = decision('ask');
  let asked = false;
  x.policy.requestApproval = () => {
    asked = true;
    return new Promise(() => undefined);
  };
  let ended = false;
  const stalled = x.call(w.ctx, 'desk', { op: 'send', n: 2 }).finally(() => (ended = true));
  await until('it asks', () => asked);
  await x.clock.advance(2_000);
  await rest();
  assert.ok(ended, 'a question that cannot be asked does not hold the call');
  assert.equal((await stalled).code, 'timeout');
  assert.match(textIn(await stalled), /nothing was done/);
  assert.deepEqual(actions(x), ['superseded', 'superseded']);
  await w.end();
});

test('executor.deadline: waiting for other calls does not count', async (t) => {
  const open = Promise.withResolvers<void>();
  const desk = fakeTool('desk', {
    read: {
      does: async () => {
        await open.promise;
        return words('read');
      },
    },
    keep: { effect: 'internal_write', timeoutMs: 2_000 },
  });
  const x = await start(t, desk);
  const w = await atWork(x);
  const both = Promise.all([x.call(w.ctx, 'desk', { op: 'read' }), x.call(w.ctx, 'desk', { op: 'keep' })]);
  await until('the read is under way', () => desk.ran.length === 1);
  await x.clock.advance(5_000);
  open.resolve();
  assert.deepEqual(
    (await both).map((r) => r.code),
    [undefined, undefined],
  );
  await w.end();
});

test('executor.gate: the answer to a question reaches a tool without a word of its own on it', async (t) => {
  const desk = fakeTool('desk', {
    ask: {
      effect: 'internal_write',
      does: (_: unknown, ctx: { cards: BotCards }) => {
        const card = ctx.cards.create('question', { prompt: 'Which day?', allowFreeText: true });
        return words('', { wait: { needs: 'question', card, expiresAt: 9e12 } });
      },
    },
  });
  const x = await start(t, desk);
  const w = await atWork(x);
  const { wait } = await x.call(w.ctx, 'desk', { op: 'ask' });
  const ref = wait?.needs === 'question' ? wait.card : assert.fail('it waits for no card');
  // As the gateway keeps it: the plain words.
  x.tx((tx) => {
    const id = ref;
    const body = { prompt: 'Which day?', allowFreeText: true, answer: 'On Friday' };
    tx.updateCard(id, { body, state: 'resolved', resolvedBy: DEVICE });
  });
  const [ended] = await x.executor.resume({ ...w.ctx, resumed: { ref, by: 'answer' } });
  assert.match(textIn(ended?.result ?? words('')), /"answer":"On Friday"/);
  await w.end();
});

test('executor.flush: a call before a compaction never waits and asks nothing, and its labels stay', async (t) => {
  for (const effect of ['internal_write', 'external_effect'] as const) {
    let refused = '';
    const save = {
      ...{ effect, flush: true as const, labels: 'per_result' as const },
      does: (_: unknown, ctx: { cards: { create(kind: 'question', body: never): string } }) => {
        try {
          ctx.cards.create('question', { text: 'Which one?', options: ['a', 'b'] } as never);
        } catch (e) {
          refused = String(e);
        }
        return words('saved', {
          labels: MAIL,
          wait: { needs: 'question', card: 'crd_none', expiresAt: 9e12 },
        });
      },
    };
    const x = await start(t, fakeTool('notes', { save }));
    const w = await atWork(x);
    const flush = x.executor.as({ progress: () => undefined, flush: true });
    const r = await flush.call({ id: 'c1', name: 'notes', args: { op: 'save' } }, w.ctx);
    assert.equal(r.wait, undefined, effect);
    assert.match(textIn(r), /saved[^]*cannot wait/, effect);
    assert.deepEqual([r.labels, x.labels.read(w.run.threadId).labels], [MAIL, MAIL], effect);
    assert.match(refused, /nothing can be asked now/, effect);
    assert.deepEqual(await x.executor.resume(w.ctx), [], effect);
    // The lane of the run is not held either.
    assert.equal((await x.call(w.ctx, 'notes', { op: 'save', n: 1 })).wait?.needs, 'question', effect);
    await w.end();
  }
});
