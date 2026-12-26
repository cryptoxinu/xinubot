import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { atWork, rest, until } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { fakeModule } from '../support/fake-start.ts';
import { fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

test('executor.order: four reads side by side, everything else alone and in the order given', async (t) => {
  const gates = new Map<number, PromiseWithResolvers<void>>();
  const now: string[] = [];
  const slow = async (args: { n?: Json }): Promise<ReturnType<typeof words>> => {
    const n = Number(args.n);
    now.push(`+${n}`);
    const gate = Promise.withResolvers<void>();
    gates.set(n, gate);
    await gate.promise;
    now.push(`-${n}`);
    return words(`result ${n}`);
  };
  const x = await toolStart(t, [
    fakeTool('t', { read: { does: slow }, write: { effect: 'internal_write', does: slow } }),
  ]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const ops = ['read', 'read', 'read', 'read', 'read', 'write', 'write', 'read'];
  const all = Promise.all(ops.map((op, n) => x.call(w.ctx, 't', { op, n })));
  const open = async (n: number, sofar: string[]): Promise<void> => {
    await rest();
    assert.deepEqual(now, sofar);
    gates.get(n)?.resolve();
  };
  await open(2, ['+0', '+1', '+2', '+3']);
  await open(0, ['+0', '+1', '+2', '+3', '-2', '+4']);
  for (const n of [1, 3, 4]) gates.get(n)?.resolve();
  await rest();
  assert.equal(now.at(-1), '+5');
  gates.get(5)?.resolve();
  await rest();
  assert.deepEqual(now.slice(-2), ['-5', '+6']);
  gates.get(6)?.resolve();
  await rest();
  gates.get(7)?.resolve();
  assert.deepEqual(
    (await all).map(textIn),
    ops.map((_, n) => `result ${n}`),
  );
  await w.end();
});

test('executor.limits: a slow tool is cut off, a stop ends it, a long result is kept whole and shown in part', async (t) => {
  let signal: AbortSignal | null = null;
  const never = (_: unknown, ctx: { signal: AbortSignal }): Promise<never> => {
    signal = ctx.signal;
    return new Promise(() => undefined);
  };
  const long = `${'a'.repeat(12_000)}${'b'.repeat(5_000)}${'c'.repeat(2_000)}`;
  const x = await toolStart(t, [
    fakeTool('t', {
      hang: { does: never },
      quick: { does: never, timeoutMs: 2_000 },
      long: { does: () => words(long) },
    }),
  ]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  for (const [op, ms] of [
    ['hang', 60_000],
    ['quick', 2_000],
  ] as const) {
    signal = null;
    const r = x.call(w.ctx, 't', { op });
    await until('the tool runs', () => signal !== null);
    await x.clock.advance(ms - 1);
    assert.equal((signal as AbortSignal | null)?.aborted, false);
    await x.clock.advance(1);
    assert.equal((await r).code, 'timeout');
    assert.equal((signal as AbortSignal | null)?.aborted, true);
  }
  const r = await x.call(w.ctx, 't', { op: 'long' });
  const step = x.steps(w.run.id).at(-1);
  const { result } = await x.stored(step?.blob ?? '');
  assert.equal(result?.full?.length, 64);
  assert.equal(
    textIn(r),
    `${'a'.repeat(12_000)}\n[5000 characters are left out here. The whole text is the file ${result.full}.]\n${'c'.repeat(2_000)}`,
  );
  let whole = '';
  for await (const part of x.blobs.open(result.full)) whole += Buffer.from(part).toString();
  assert.equal(whole, long);

  signal = null;
  const cut = x.call(w.ctx, 't', { op: 'hang' });
  await until('the tool runs', () => signal !== null);
  x.e.cancel(w.run.id, 'owner');
  assert.equal(textIn(await cut), 'stopped by the owner');
  await w.end();
});

test('executor.stop: what goes outside has two seconds to end after a stop, and everything else hears it at once', async (t) => {
  for (const [effect, ms] of [
    ['external_effect', 2000],
    ['internal_write', 0],
  ] as const) {
    let signal: AbortSignal | null = null;
    const does = (_: unknown, ctx: { signal: AbortSignal }): Promise<never> => {
      signal = ctx.signal;
      return new Promise(() => undefined);
    };
    const x = await toolStart(t, [fakeTool('t', { go: { effect, does } })]);
    x.policy.usual = decision('allow');
    const w = await atWork(x);
    // The run may be over before the tool, and then nobody takes its result.
    const cut = x.call(w.ctx, 't', { op: 'go' }).catch(() => null);
    await until('the tool runs', () => signal !== null);
    x.e.cancel(w.run.id, 'owner');
    await rest();
    if (ms > 0) {
      await x.clock.advance(ms - 1);
      assert.equal((signal as AbortSignal | null)?.aborted, false);
      await x.clock.advance(1);
    }
    assert.equal((signal as AbortSignal | null)?.aborted, true);
    await cut;
    await w.end();
  }
});

test('executor.module_off: a tool of a part that is off says why, and one that has not begun is started first', async (t) => {
  let works = false;
  const tool = fakeTool('late_tool', { get: {} });
  const late = fakeModule('late-part', {
    wire: (h) => h.extend('toolRegistry', (r) => r.register(tool)),
    work: () =>
      works ? Promise.resolve() : Promise.reject(new XinuError('needs_sign_in', 'nobody is signed in')),
  });
  const x = await toolStart(t, [], { more: { more: [late] } });
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const r = await x.call(w.ctx, 'late_tool', { op: 'get' });
  assert.equal(r.code, 'tool_failed');
  assert.match(textIn(r), /late-part is off: .*nobody is signed in/);
  works = true;
  await x.clock.advance(60_000);
  assert.equal(textIn(await x.call(w.ctx, 'late_tool', { op: 'get' })), 'late_tool.get did it');
  await w.end();
});

test('order.late_write: a call that is over writes nothing more, in its step or beside it', async (t) => {
  const go = Promise.withResolvers<void>();
  const late: { code?: string; wrote: number; card?: string } = { wrote: 0 };
  const code = (e: unknown): string => String((e as { code?: string }).code);
  const x = await toolStart(t, [
    fakeTool('t', {
      write: {
        effect: 'internal_write',
        async does(_, ctx) {
          await go.promise;
          try {
            ctx.commit(() => {
              late.wrote += 1;
              return words('it is done');
            });
          } catch (e) {
            late.code = code(e);
          }
          try {
            ctx.cards.create('text', { markdown: 'It is done.' });
          } catch (e) {
            late.card = code(e);
          }
          return words('it is done');
        },
      },
    }),
  ]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  const r = x.call(w.ctx, 't', { op: 'write' });
  await x.clock.advance(61_000);
  const told = await r;
  const before = x.steps(w.run.id).at(-1);
  go.resolve();
  await rest();
  assert.deepEqual(late, { wrote: 0, code: 'timeout', card: 'timeout' });
  const after = x.steps(w.run.id).at(-1);
  assert.deepEqual(after, before, 'the record says what the model was told');
  const { result } = await x.stored(after?.blob ?? '');
  assert.equal(result?.isError, true);
  assert.equal(result.code, told.code);
  assert.equal(x.cards('text').length, 0);
  await w.end();
});
