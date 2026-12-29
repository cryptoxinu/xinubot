import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { Running } from '../../src/host.ts';
import type { CallContext } from '../../src/ports.ts';
import { Mutations, type RouteHandler, mount } from '../../src/routes.ts';
import type { ClientOp } from '../../src/store/index.ts';
import { settle } from '../support/fake-clock.ts';
import { type FakeStart, fakeModule, fakeStart } from '../support/fake-start.ts';
import { codeIs } from '../support/temp-store.ts';

const OP: ClientOp = { deviceId: 'dev', clientOpId: 'op-1', route: 'POST /threads', bodyDigest: 'd' };
const CALLER: CallContext = { deviceId: 'dev', kind: 'phone', epoch: 1 };

interface Prepared {
  f: FakeStart;
  daemon: Running;
  send: (change?: Partial<ClientOp>) => ReturnType<Mutations['answer']>;
}
async function withRoute(
  t: TestContext,
  h: Partial<RouteHandler<unknown, unknown>>,
  work = (): Promise<void> => Promise.resolve(),
): Promise<Prepared> {
  const f = fakeStart(t);
  const daemon = await f.start([
    fakeModule('owner', {
      wire: () =>
        mount('POST /threads', {
          handle: (tx) => {
            tx.append({ type: 'system.paused', payload: { by: 'owner' } });
            return { status: 201, response: { n: 1 } };
          },
          ...h,
        }),
      work,
    }),
  ]);
  const store = f.store;
  assert.ok(store !== null);
  const all = new Mutations({ store, clock: f.clock, need: (m) => daemon.need(m) });
  return { f, daemon, send: (change = {}) => all.answer({ ...OP, ...change }, {}, CALLER) };
}

test('ops.unstored: what stands without the store is answered, and what does not keeps its error', async (t) => {
  let stands = true;
  let undone = 0;
  const { f, send } = await withRoute(t, {
    handle: () => {
      throw new XinuError('disk_low', 'the disk is full');
    },
    undo: () => void (undone += 1),
    unstored: () => (stands ? { status: 200, response: { paused: true } } : null),
  });
  const answer = await send();
  assert.deepEqual([answer.status, answer.response, answer.repeated], [200, { paused: true }, false]);
  assert.deepEqual([f.store?.head().seq, undone], [0, 1]);
  // Nothing remembers that answer, so the same operation is tried anew.
  stands = false;
  await assert.rejects(send(), codeIs('disk_low'));
});

test('ops.repeat: many at once write once, and none is answered before the work after the commit has ended', async (t) => {
  let runs = 0;
  let end: () => void = () => undefined;
  const { f, send } = await withRoute(t, {
    prepare: () => Promise.resolve(),
    after: () => {
      runs += 1;
      return new Promise((resolve) => (end = resolve));
    },
  });
  let answered = 0;
  const all = Array.from({ length: 50 }, () => send().finally(() => (answered += 1)));
  await settle();
  assert.deepEqual([f.store?.head().seq, runs, answered], [1, 1, 0]);
  end();
  const answers = await Promise.all(all);
  assert.equal(answers.filter((a) => !a.repeated).length, 1);
  for (const a of answers) assert.deepEqual([a.status, a.response], [201, { n: 1 }]);
  // A later repeat runs it again, because a restart may have cut it off.
  const again = send();
  await settle();
  assert.equal(runs, 2);
  end();
  assert.equal((await again).repeated, true);
  await assert.rejects(send({ bodyDigest: 'other' }), codeIs('conflict'));
});

test('ops.repeat: work after the commit that takes more than 10 seconds answers timeout, and the result stands', async (t) => {
  let end: () => void = () => undefined;
  const { f, send } = await withRoute(t, { after: () => new Promise((resolve) => (end = resolve)) });
  const late = assert.rejects(send(), codeIs('timeout'));
  await f.clock.advance(10_000);
  await late;
  const second = send();
  await settle();
  end();
  assert.deepEqual(await second, { status: 201, response: { n: 1 }, repeated: true });
  assert.equal(f.store?.head().seq, 1);
});

test('ops.repeat: a route starts its module, says when that is off, and still gives an answer it has stored', async (t) => {
  let off = false;
  const work = (): Promise<void> => (off ? Promise.reject(new Error('no')) : Promise.resolve());
  const { f, daemon, send } = await withRoute(t, {}, work);
  assert.equal((await send()).status, 201);
  assert.equal(daemon.health()[1]?.state, 'ready');
  await daemon.stop();

  off = true;
  const broken = await f.start([
    fakeModule('owner', { wire: () => mount('POST /threads', { handle: () => assert.fail() }), work }),
  ]);
  const store = f.store;
  assert.ok(store !== null);
  const all = new Mutations({ store, clock: f.clock, need: (m) => broken.need(m) });
  assert.deepEqual(await all.answer(OP, {}, CALLER), { status: 201, response: { n: 1 }, repeated: true });
  await assert.rejects(all.answer({ ...OP, clientOpId: 'op-2' }, {}, CALLER), codeIs('tool_failed'));
  await assert.rejects(all.answer({ ...OP, route: 'POST /pause' }, {}, CALLER), codeIs('not_found'));
});

test('ops.repeat: a request that waits for its module when the stop begins does nothing', async (t) => {
  const did: string[] = [];
  const f = fakeStart(t);
  const daemon = await f.start([
    fakeModule('owner', {
      wire: () =>
        mount('POST /threads', {
          prepare: () => Promise.resolve(void did.push('prepare')),
          handle: (tx) => {
            did.push('handle');
            tx.append({ type: 'system.paused', payload: { by: 'owner' } });
            return { status: 202, response: {} };
          },
          after: () => void did.push('after'),
        }),
      work: (_, tried) => new Promise((resolve) => tried.signal.addEventListener('abort', () => resolve())),
      stop: () => new Promise(() => undefined),
    }),
  ]);
  const store = f.store;
  assert.ok(store !== null);
  const all = new Mutations({ store, clock: f.clock, need: (m) => daemon.need(m) });
  const refused = assert.rejects(all.answer(OP, {}, CALLER), codeIs('tool_failed'));
  await settle();
  const stop = daemon.stop();
  await refused;
  await settle();
  assert.deepEqual([did, store.head().seq], [[], 0]);
  await f.clock.advance(10_000);
  await stop;
});
