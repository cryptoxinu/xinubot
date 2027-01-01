import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Calls } from '../../src/connections/calls.ts';
import { Health } from '../../src/connections/health.ts';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { Parts } from '../../src/connections/parts.ts';
import { descriptorNamed } from '../../src/connections/registry.ts';
import type { Access } from '../../src/connections/renewal.ts';
import { changeRow } from '../../src/connections/rows.ts';
import type { ConnectionReason, Credentials } from '../../src/connections/types.ts';
import { connectionsStart } from '../support/connections-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { FakeClock, settle } from '../support/fake-clock.ts';

// What a stop of the daemon does to a look at an account and to a catch-up that are under way. The store stays open here, so
// that whatever is written after the stop is seen.

/** After these minutes each, a service that does not answer is asked again. After the last one the owner hears of it. */
const TRIES = [1, 5, 15, 15, 15, 15, 15];

/** An account that works, and a monitor of it beside that of the daemon, with a clock of its own. */
async function watched(t: TestContext) {
  const x = await connectionsStart(t);
  x.thread();
  const { id } = await x.add('lists');
  x.keys.keys.set('k', sam);
  await x.enter(id, { key: 'k' });
  await x.check(id);
  const descriptor = descriptorNamed('lists') ?? assert.fail('there is no such service');
  const clock = new FakeClock();
  const logged: string[] = [];
  const log = { info: () => undefined, error: (event: string) => void logged.push(event) };
  const calls = new Calls(() => log);
  const store = { isOpen: true };
  const key: Credentials = { token: () => Promise.resolve('k'), entry: () => 'k', claims: () => null };
  const access = {
    credentials: () => Promise.resolve(key),
    isRenewable: () => Promise.resolve(false),
    renew: () => Promise.resolve(),
  };
  const parts = {
    ...{ clock, log: () => log },
    store: () => (store.isOpen ? x.f.store : assert.fail('the store is closed')),
    ...{ signals: () => null, holds: () => null },
  } as unknown as Parts;
  const health = new Health(parts, access as unknown as Access, calls);
  return { x, id, descriptor, clock, logged, calls, health, store, access };
}
type Watched = Awaited<ReturnType<typeof watched>>;

/** The last try before the owner hears of it is under way, and its request ends with its signal. */
async function atLastTry(w: Watched): Promise<{ fails: () => void }> {
  const answer = Promise.withResolvers<ConnectionReason | null>();
  const fails = (): void => answer.resolve('server_unreachable');
  let asked = 0;
  w.descriptor.health = (_a, c) => {
    asked += 1;
    if (asked < TRIES.length) return Promise.resolve('server_unreachable');
    c.signal?.addEventListener('abort', fails, { once: true });
    return answer.promise;
  };
  w.health.report(w.id, 'server_unreachable');
  for (const minutes of TRIES) await w.clock.advance(minutes * 60_000);
  assert.equal(asked, TRIES.length);
  assert.equal(w.x.row(w.id)['state'], 'ok');
  return { fails };
}
const openCards = ({ x }: Watched): number => x.cards('sign_in').filter((c) => c.state === 'open').length;

test('health.stop: a last try that the service does not answer asks the owner to sign in', async (t) => {
  const w = await watched(t);
  (await atLastTry(w)).fails();
  await settle();
  assert.equal(w.x.row(w.id)['state'], 'needs_sign_in');
  assert.equal(openCards(w), 1);
});

for (const [by, end] of [
  [
    'a stop of the daemon',
    ({ health, calls }: Watched): void => {
      health.stop();
      calls.end();
    },
  ],
  ['the end of its calls', ({ id, calls }: Watched): void => void calls.stop(id, () => Promise.resolve())],
] as const)
  test(`health.stop: a last try that is cut by ${by} never marks the account as one that needs a sign-in`, async (t) => {
    const w = await watched(t);
    await atLastTry(w);
    const before = w.x.row(w.id);
    end(w);
    await settle();
    assert.equal(w.x.row(w.id)['state'], 'ok');
    assert.deepEqual(w.x.row(w.id), before);
    assert.equal(openCards(w), 0);
    assert.deepEqual(w.clock.due, []);
    assert.deepEqual(w.logged, []);
  });

for (const [what, begin] of [
  ['a look', ({ health, id }: Watched): Promise<void> => assert.rejects(health.look(id), { code: 'paused' })],
  [
    'a report',
    ({ health, id }: Watched): Promise<void> => {
      health.report(id, 'expired');
      return Promise.resolve();
    },
  ],
] as const)
  test(`health.stop: ${what} that learns only after the stop that the access is renewable renews nothing`, async (t) => {
    const w = await watched(t);
    const answer = Promise.withResolvers<boolean>();
    let [asked, renewed] = [0, 0];
    w.descriptor.health = () => Promise.resolve('expired');
    w.access.isRenewable = () => {
      asked += 1;
      return answer.promise;
    };
    w.access.renew = () => {
      renewed += 1;
      return Promise.resolve();
    };
    const begun = begin(w);
    await settle();
    assert.equal(asked, 1);
    w.health.stop();
    w.calls.end();
    answer.resolve(true);
    await begun;
    await settle();
    assert.equal(renewed, 0);
    assert.deepEqual(w.logged, []);
  });

// The request itself is not ended here, as when the answer and what the owner does come at the same time.
for (const [what, meanwhile] of [
  [
    'a pause',
    ({ x, id }: Watched): Promise<unknown> => x.route('POST /accounts/{id}/pause', { params: { id } }),
  ],
  [
    'a new sign-in',
    ({ x, id }: Watched): Promise<unknown> =>
      Promise.resolve(x.tx((tx) => changeRow(tx, x.clock, id, { ends: true }))),
  ],
] as const)
  test(`health.late: a last try that fails after ${what} never marks the account as one that needs a sign-in`, async (t) => {
    const w = await watched(t);
    const { fails } = await atLastTry(w);
    await meanwhile(w);
    const before = w.x.row(w.id);
    fails();
    await settle();
    assert.equal(w.x.row(w.id)['state'], 'ok');
    assert.deepEqual(w.x.row(w.id), before);
    assert.equal(openCards(w), 0);
    assert.deepEqual(w.clock.due, []);
    assert.deepEqual(w.logged, []);
  });

test('health.stop: what a connector reports after the stop is not looked up in a store that may be closed', async (t) => {
  const w = await watched(t);
  const before = w.x.row(w.id);
  w.health.stop();
  w.calls.end();
  w.store.isOpen = false;
  w.health.report(w.id, 'more_access_needed');
  w.health.report(w.id, 'expired');
  await settle();
  assert.deepEqual(w.x.row(w.id), before);
  assert.deepEqual(w.logged, []);
});

test('health.catch_up: a catch-up gets the signal of its call, and its end at a stop is no failure', async (t) => {
  const w = await watched(t);
  const signals: (AbortSignal | undefined)[] = [];
  w.descriptor.catchUp = (_a, signal: AbortSignal | undefined) => {
    signals.push(signal);
    return new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(new ConnectionError('revoked')), { once: true });
    });
  };
  w.health.catchUp([w.id]);
  await settle();
  assert.deepEqual(
    signals.map((s) => s?.aborted),
    [false],
  );
  const before = w.x.row(w.id);
  w.health.stop();
  w.calls.end();
  await settle();
  assert.equal(signals[0]?.aborted, true);
  assert.deepEqual(w.x.row(w.id), before);
  assert.deepEqual(w.logged, []);
});

test('health.catch_up: none begins once the calls have ended', async (t) => {
  const w = await watched(t);
  let wasCalled = false;
  w.descriptor.catchUp = () => {
    wasCalled = true;
    return Promise.resolve();
  };
  w.calls.end();
  w.health.catchUp([w.id]);
  await settle();
  assert.equal(wasCalled, false);
  assert.deepEqual(w.clock.due, []);
  assert.deepEqual(w.logged, []);
});
