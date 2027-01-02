import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HookKey } from '@xinu/proto';
import { transients } from '../../src/gateway/ports.ts';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import { HookDoor } from '../../src/scheduler/triggers/hook-door.ts';
import { hooksOf } from '../../src/scheduler/triggers/hooks.ts';
import { every } from '../support/automations.ts';
import { rest } from '../support/engine-start.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { type Call, HookCaller } from '../support/hook-caller.ts';
import { MINUTE, id } from '../support/scheduler-lab.ts';
import { NO_LABELS } from '../support/temp-store.ts';
import { triggersLab, watches } from '../support/triggers-lab.ts';

const KEY = 'POST /automations/{bot}/{slug}/hooks/{hook}/key';
const by = (hook: string): Trigger => ({ kind: 'webhook', hook });
const REFUSED = { status: 401, body: { code: 'unauthenticated', message: 'this call is not accepted' } };

async function lab(t: TestContext) {
  const x = await triggersLab(t);
  /** The button "New key", as the gateway passes it on. */
  const newKey = async (slug: string, hook = slug): Promise<HookKey> => {
    const params = { bot: 'primary', slug, hook };
    const run = transients.get(KEY) ?? assert.fail('the route is not there');
    const { response } = await run.run({ params, body: { clientOpId: 'op' } }, {
      deviceId: 'dev_1',
    } as Parameters<typeof run.run>[1]);
    return response as unknown as HookKey;
  };
  const callerOf = async (slug: string, hook = slug) =>
    new HookCaller(await newKey(slug, hook), () => x.b.clock.now());
  const make = async (slug: string, trigger: Trigger = by(slug), more: Partial<Automation> = {}) => {
    await x.make(watches(slug, trigger, more));
    await rest();
    return callerOf(slug);
  };
  return { x, newKey, callerOf, make };
}

test('webhook.attacks: a signed call starts one tainted run, and its repeat is told the same and runs nothing', async (t) => {
  const { x, make } = await lab(t);
  const door = await make('door');
  const call: Call = { delivery: 'one', body: '{"who":"the postman"}' };
  const first = await door.call(call);
  await rest();
  const [o] = x.all('door');
  assert.deepEqual(first, { status: 202, body: { occurrenceId: o?.id } });
  assert.deepEqual(o?.labels, {
    ...{ spaces: ['personal'], private: true, untrusted: true, privateSources: ['hook:door'] },
  });
  assert.deepEqual(x.scripts.seen[0]?.input.events, [
    { hook: 'door', delivery: 'one', at: x.b.clock.now(), body: { who: 'the postman' } },
  ]);
  assert.deepEqual(await door.call(call), first);
  await x.b.crash();
  await rest();
  const again = new HookCaller({ ...door.key, address: await addressNow() }, () => x.b.clock.now());
  assert.deepEqual(await again.call({ ...call, body: '{"who":"somebody else"}' }), first);
  assert.equal(x.all('door').length, 1);

  async function addressNow(): Promise<string> {
    // The port is another one in each process of a test.
    const { address } = (await make('other')).key;
    return address.replace(/other$/, 'door');
  }
});

test('webhook.accepted: a call that was taken is done, however long the daemon is away after it', async (t) => {
  const { x, make } = await lab(t);
  const door = await make('door');
  x.scripts.answer = () => new Promise(() => undefined);
  assert.equal((await door.call({ delivery: 'one' })).status, 202);
  await rest();
  assert.deepEqual([x.scripts.seen.length, x.states('door')], [1, ['due']], 'it is at work');
  x.scripts.answer = () => ({ result: 'nothing' });
  await x.b.crash(() => x.b.clock.set(10 * MINUTE));
  await rest();
  assert.deepEqual([x.scripts.seen.length, x.states('door')], [2, ['nothing_to_do']]);
});

test('webhook.attacks: a name that is not there, a wrong signature and an old time have one answer, and start nothing', async (t) => {
  const { x, make, newKey } = await lab(t);
  const door = await make('door');
  const now = Math.floor(x.b.clock.now() / 1000);
  const [time = '', delivery = '', signature = ''] = door.key.headers;
  const right = door.signed({ delivery: 'right' });
  const without = (name: string): Record<string, string> =>
    Object.fromEntries(Object.entries(right.headers).filter(([k]) => k !== name));
  const wrong: Record<string, Promise<unknown>> = {
    'no such hook': door.call({ path: '/v1/hooks/window' }),
    'another key': new HookCaller({ ...door.key, key: 'a-guess' }, () => x.b.clock.now()).call(),
    'another body': door.send(right.headers, Buffer.from('{"more":true}')),
    'a new delivery with the old signature': door.send({ ...right.headers, [delivery]: 'fresh' }, right.body),
    'a new time with the old signature': door.send({ ...right.headers, [time]: String(now + 1) }, right.body),
    'too old': door.call({ at: now - 301 }),
    'too early': door.call({ at: now + 301 }),
    'no time': door.send(without(time), right.body),
    'no delivery': door.send(without(delivery), right.body),
    'no signature': door.send(without(signature), right.body),
    'another version': door.call({ signature: `v2=${'0'.repeat(64)}` }),
    'a delivery with other signs': door.call({ delivery: 'a%b' }),
    'a page in a browser': door.call({ headers: { origin: 'https://example.com' } }),
  };
  for (const [name, answered] of Object.entries(wrong)) assert.deepEqual(await answered, REFUSED, name);
  for (const [method, path] of [
    ['GET', '/v1/hooks/door'],
    ['POST', '/v1/hooks/door/more'],
    ['POST', '/v1/threads'],
  ] as const)
    assert.equal((await door.call({ method, path })).status, 404);
  await rest();
  assert.equal(x.all('door').length, 0);
  assert.equal((await door.send(right.headers, right.body)).status, 202, 'none of them took its place');

  // With another key the one before counts for nothing, also for what was signed before.
  const next = new HookCaller(await newKey('door'), () => x.b.clock.now());
  assert.deepEqual(await door.call(), REFUSED);
  assert.deepEqual(await door.send(right.headers, right.body), REFUSED);
  assert.equal((await next.call()).status, 202);
});

test('webhook.attacks: with the clock turned back an old call runs nothing twice', async (t) => {
  const { x, make } = await lab(t);
  const door = await make('door');
  const old = door.signed({ delivery: 'old' });
  const first = await door.send(old.headers, old.body);
  await rest();
  x.b.clock.set(60 * MINUTE);
  assert.deepEqual(await door.send(old.headers, old.body), REFUSED);
  x.b.clock.set(-60 * MINUTE);
  assert.deepEqual(await door.send(old.headers, old.body), first);
  assert.deepEqual(await door.send({ ...old.headers, 'X-Xinu-Delivery': 'new' }, old.body), REFUSED);
  await rest();
  assert.equal(x.all('door').length, 1);
});

test('webhook.attacks: a body that is too large and a flood are turned away, and no other hook feels it', async (t) => {
  const { x, make } = await lab(t);
  const door = await make('door');
  const other = await make('other');
  const huge = String(256 * 1024 + 1);
  const head = await door.call({ only: 'head', headers: { 'content-length': huge } });
  assert.equal(head.status, 413, 'said before any of it has come');
  assert.equal((await door.call({ body: 'x'.repeat(256 * 1024) })).status, 202);
  for (let i = 1; i < 30; i++) assert.equal((await door.call({ delivery: `n${i}` })).status, 202);
  assert.equal((await door.call({ delivery: 'n30' })).status, 429);
  assert.equal((await door.call({ delivery: 'n1' })).status, 202, 'it was taken before');
  assert.equal((await other.call()).status, 202);
  await x.pass(MINUTE);
  assert.equal((await door.call({ delivery: 'n30' })).status, 202, 'it may come again');
  await rest();
  assert.equal(x.all('door').length, 31);
});

test('webhook.attacks: paused or held it says so and takes nothing, and the same call counts later', async (t) => {
  const { x, make } = await lab(t);
  const door = await make('door');
  const call: Call = { delivery: 'one' };
  const later = { status: 503, body: { code: 'paused', message: 'nothing is taken now' } };
  await x.b.port('engine').pause('dev_1');
  assert.deepEqual(await door.call(call), later);
  await x.b.port('engine').resume('dev_1');
  x.b.tx((t) => x.b.port('holds').add(t, id('door'), 'owner'));
  assert.deepEqual(await door.call(call), later);
  x.b.tx((t) => x.b.port('holds').end(t, id('door'), 'owner'));
  assert.equal(x.all('door').length, 0);
  assert.equal((await door.call(call)).status, 202);
  await rest();
  // Nothing listens when no hook is switched on.
  x.b.tx((t) => x.versions.disable(t, x.stored('door'), 'disabled'));
  await rest();
  await assert.rejects(door.call(), { code: 'ECONNREFUSED' });
});

test('webhook.one_name: a hook belongs to one automation, and its key goes to no other', async (t) => {
  const { x, make, callerOf } = await lab(t);
  // With this one switched on the way in stays open all the time.
  await make('other');
  const door = await make('door');
  assert.throws(() => x.propose(watches('second', by('door'))), /starts another automation already/);
  assert.throws(
    () => x.propose(watches('twice', { kind: 'group', any: [by('bell'), by('bell')] })),
    /stands there twice/,
  );
  // Another version of the same one keeps its key: whoever calls need not be told.
  await x.make(watches('door', by('door'), { name: 'The front door' }));
  await rest();
  assert.equal((await door.call()).status, 202);
  x.b.tx((t) => x.versions.remove(t, id('door'), { bot: 'primary', by: 'owner', labels: NO_LABELS }));
  await x.make(watches('second', by('door')));
  await rest();
  assert.deepEqual(
    x.b.read((r) => hooksOf(r, id('second'))),
    [{ hook: 'door', hasKey: false }],
  );
  // Xinu Host still has the key of the one that is gone.
  assert.deepEqual(await door.call(), REFUSED);
  assert.equal(x.all('second').length, 0);
  const second = await callerOf('second', 'door');
  const old = new HookCaller({ ...second.key, key: door.key.key }, () => x.b.clock.now());
  assert.deepEqual(await old.call(), REFUSED);
  assert.equal((await second.call()).status, 202);
});

test('webhook.group: a call or a time, and a text that is no JSON comes as it is', async (t) => {
  const { x, callerOf } = await lab(t);
  await x.make(watches('either', { kind: 'group', any: [every('0 18 * * *'), by('bell')] }));
  await rest();
  const bell = await callerOf('either', 'bell');
  const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
  const first = await bell.call({ delivery: 'one', body: 'ding' });
  assert.deepEqual(await bell.call({ delivery: 'one' }), first);
  await rest();
  assert.equal((await bell.call({ delivery: 'two', body: deep })).status, 202);
  await x.pass(2 * MINUTE, MINUTE);
  assert.deepEqual(
    x.all('either').map((o) => o.key),
    ['m1:h:one', 'm1:h:two'],
  );
  assert.deepEqual(
    x.scripts.seen.flatMap((j) => j.input.events).map((e) => e['body']),
    ['ding', deep],
  );
});

test('webhook.no_door: where nobody may call from outside nothing is opened, and no key is given', async () => {
  const door = new HookDoor({
    ...{ port: null, clock: new FakeClock() },
    log: () => assert.fail('it is no fault'),
    take: () => assert.fail('a call came in'),
  });
  await door.set(true);
  assert.equal(door.problem, null);
  await assert.rejects(door.requireOpen(), { code: 'conflict' });
});
