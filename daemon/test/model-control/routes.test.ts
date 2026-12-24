/**
 * The Models routes (L40): set and read a scoped choice, and the change-for-everyone preview / apply / undo, driven
 * through the mounted handlers against an in-memory store.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { BotList } from '../../src/gateway/ports.ts';
import type { ModelControl, ModelRef } from '../../src/models/types.ts';
import type { CallContext, Clock } from '../../src/ports.ts';
import { emptyRegistries, registeringAs } from '../../src/registry.ts';
import { mountRoutes } from '../../src/model-control/routes.ts';
import { InMemorySelectionStore } from '../../src/model-control/store.ts';
import type { Resolved, Selection } from '../../src/model-control/types.ts';
import { routes } from '../../src/routes.ts';
import type { Tx } from '../../src/store/index.ts';

const ref = (model: string, profile?: string): ModelRef => ({
  provider: 'anthropic',
  model,
  ...(profile === undefined ? {} : { profile }),
});
const sel = (model: string): Selection => ({ refs: [ref(model)], mode: 'fixed' });

const clock: Clock = { now: () => 1_000, timer: () => ({ cancel: () => undefined }) } as unknown as Clock;
const ctx = { deviceId: 'dev1', kind: 'phone', epoch: 1 } as CallContext;
const okResolved: Resolved = { outcome: 'none', chain: [], mode: 'fixed', from: 'everyone', why: 'none' };

/** A bot list with two active bots, one archived; the handler keeps only the active ones. */
const botList: BotList = {
  list: () =>
    [
      { slug: 'ada', name: 'ada', state: 'active', primary: true, spaces: ['work'] },
      { slug: 'ben', name: 'ben', state: 'active', primary: false, spaces: ['home'] },
      { slug: 'old', name: 'old', state: 'archived', primary: false, spaces: ['work'] },
    ] as ReturnType<BotList['list']>,
};

function wire(store: InMemorySelectionStore, resolve: (a: never) => Resolved = () => okResolved): void {
  emptyRegistries();
  registeringAs('model-control', () =>
    mountRoutes({
      store: () => store,
      resolve: resolve as never,
      control: () => ({}) as ModelControl,
      allowed: () => (c: ModelRef[]) => c,
      bots: () => botList,
      clock,
    }),
  );
}
const call = (id: string, q: unknown): { status: number; response: Record<string, unknown> } =>
  routes.get(id as never)!.handle({} as Tx, { params: {}, query: q, body: q }, ctx, undefined) as never;

test('routes POST /models/choice: everyone, bot and thread scopes write the right rows; a space scope is refused', () => {
  const store = new InMemorySelectionStore();
  wire(store);
  call('POST /models/choice', { role: 'talk', scope: 'everyone', choice: sel('opus') });
  call('POST /models/choice', { role: 'talk', scope: 'bot', id: 'ada', choice: sel('sonnet') });
  call('POST /models/choice', { role: 'talk', scope: 'thread', id: 'thr_1', choice: sel('haiku') });
  assert.deepEqual(store.read({ kind: 'everyone', role: 'talk' }), sel('opus'));
  assert.deepEqual(store.read({ kind: 'bot', id: 'ada', role: 'talk' }), sel('sonnet'));
  assert.deepEqual(store.read({ kind: 'thread', id: 'thr_1', role: 'talk' }), sel('haiku'));
  assert.throws(
    () => call('POST /models/choice', { role: 'talk', scope: 'space', id: 'work', choice: sel('opus') }),
    (e: unknown) => e instanceof XinuError && e.code === 'unsupported',
  );
  // An absent choice clears the row.
  call('POST /models/choice', { role: 'talk', scope: 'bot', id: 'ada' });
  assert.equal(store.read({ kind: 'bot', id: 'ada', role: 'talk' }), null);
});

test('routes GET /models/choice: returns the stored choice at the scope and the resolver view', () => {
  const store = new InMemorySelectionStore([
    { key: { kind: 'everyone', role: 'talk' }, choice: sel('opus') },
  ]);
  const resolved: Resolved = {
    outcome: 'ok',
    chain: [ref('opus')],
    mode: 'fixed',
    from: 'everyone',
    why: 'w',
  };
  wire(store, () => resolved);
  const { response } = call('GET /models/choice', { role: 'talk', scope: 'everyone', space: 'work' });
  assert.deepEqual(response['current'], sel('opus'));
  assert.deepEqual(response['resolved'], resolved);
});

test('routes POST /models/everyone: preview lists the moving bots, apply writes once, undo puts it back', () => {
  const store = new InMemorySelectionStore();
  wire(store);
  const preview = call('POST /models/everyone/preview', {
    role: 'talk',
    choice: sel('opus'),
    keepPerBot: false,
  });
  assert.equal(preview.response['revision'], 0);
  assert.equal((preview.response['changes'] as unknown[]).length, 2, 'both active bots move');

  const applied = call('POST /models/everyone/apply', {
    role: 'talk',
    choice: sel('opus'),
    keepPerBot: false,
    revision: 0,
  });
  assert.equal(applied.response['revision'], 1);
  assert.deepEqual(store.read({ kind: 'everyone', role: 'talk' }), sel('opus'));

  // A second apply against the now-stale revision 0 is refused with conflict.
  assert.throws(
    () =>
      call('POST /models/everyone/apply', {
        role: 'talk',
        choice: sel('sonnet'),
        keepPerBot: false,
        revision: 0,
      }),
    (e: unknown) => e instanceof XinuError && e.code === 'conflict',
  );

  // Undo with the inverse writes the apply returned, against the revision it left behind.
  const undone = call('POST /models/everyone/undo', {
    revision: applied.response['revision'],
    writes: applied.response['inverse'],
  });
  assert.equal(undone.response['revision'], 2);
  assert.equal(store.read({ kind: 'everyone', role: 'talk' }), null, 'everyone default cleared again');
});
