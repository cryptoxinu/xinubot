import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DaemonModule } from '../../src/host.ts';
import { settle } from '../support/fake-clock.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { shipped } from '../support/shipped.ts';

test('stop.deadline: a module that never stops is left behind after 10 seconds, and the next start is clean', async (t) => {
  const f = fakeStart(t);
  const stopped: string[] = [];
  const began = f.clock.now();
  const daemon = await f.start([
    fakeModule('engine', { core: true, stop: () => Promise.resolve(void stopped.push('engine')) }),
    fakeModule('stuck', { stop: () => new Promise(() => undefined) }),
    fakeModule('broken', { stop: () => Promise.reject(new Error('no')) }),
    fakeModule('mail', {
      stop: (deadline) => Promise.resolve(void stopped.push(`mail ${deadline - began}`)),
    }),
  ]);
  const store = f.host?.store;
  store?.tx((tx) => tx.append({ type: 'system.paused', payload: { by: 'owner' } }));
  let over = false;
  const stop = daemon.stop().then(() => (over = true));
  assert.equal(daemon.stop(), daemon.stop());
  // The three others share one of the two turns that are left after `serve`; half a second is kept for the store.
  await f.clock.advance(4_749);
  assert.deepEqual([over, f.serving, stopped], [false, false, ['mail 4750']]);
  await f.clock.advance(1);
  await stop;
  assert.deepEqual(stopped, ['mail 4750', 'engine']);
  assert.throws(() => store?.head());
  for (const name of ['stuck', 'broken']) {
    assert.ok(
      f.lines.some((l) => l.includes('stop.failed') && l.includes(name)),
      name,
    );
  }
  await f.start([]);
  assert.equal(f.host?.store.head().seq, 1);
});

test('stop.deadline: a try under way is told, and none begins after it', async (t) => {
  const f = fakeStart(t);
  let live: () => boolean = () => false;
  const began: string[] = [];
  const daemon = await f.start([
    fakeModule('working', {
      work: (_, tried) => {
        live = () => tried.live();
        return new Promise((resolve) => tried.signal.addEventListener('abort', () => resolve()));
      },
    }),
    fakeModule('later', { work: () => Promise.resolve(void began.push('later')) }),
  ]);
  await f.clock.advance(0);
  assert.ok(live());
  await daemon.stop();
  await settle();
  assert.equal(live(), false);
  assert.equal(await daemon.need('later'), 'off');
  daemon.resume();
  await f.clock.advance(120_000);
  assert.deepEqual(began, []);
});

test('stop.deadline: who waits for a module when the stop begins is told that it is off', async (t) => {
  for (const ends of [true, false]) {
    const f = fakeStart(t);
    const daemon = await f.start([
      fakeModule('working', {
        work: (_, tried) =>
          new Promise((resolve) => {
            if (ends) tried.signal.addEventListener('abort', () => resolve());
          }),
      }),
      fakeModule('later', { work: () => Promise.resolve() }),
    ]);
    await f.clock.advance(0);
    const answers: unknown[] = [];
    const settled = f.host?.settled(['working', 'later']).then((r) => answers.push(r));
    const waiting = daemon.need('working').then((r) => answers.push(r));
    const stop = daemon.stop();
    await Promise.all([settled, waiting]);
    assert.deepEqual(new Set(answers), new Set(['off', { working: 'off', later: 'off' }]));
    assert.equal(await daemon.need('working'), 'off');
    await f.clock.advance(10_000);
    await stop;
  }
});

test('stop.deadline: the engine is told at once and has time to write, whatever hangs before it', async (t) => {
  const f = fakeStart(t);
  const hang = (): Promise<void> => new Promise(() => undefined);
  const began = f.clock.now();
  const flushed: string[] = [];
  let told = -1;
  const daemon = await f.start(
    [
      ...['one', 'two', 'three', 'four'].map((name) => fakeModule(name, { core: true, stop: hang })),
      {
        stopMs: 3_000,
        module: fakeModule('engine', {
          core: true,
          work: (_, tried) => {
            tried.signal.addEventListener('abort', () => (told = f.clock.now() - began));
            return Promise.resolve();
          },
          stop: async (deadline) => {
            await new Promise<void>((resolve) => void f.clock.setTimer(1, resolve));
            assert.ok(deadline - f.clock.now() >= 2_500);
            f.host?.store.tx((tx) => tx.append({ type: 'system.paused', payload: { by: 'engine' } }));
            flushed.push('engine');
          },
        }),
      },
      fakeModule('gate', { core: true, stop: hang }),
      fakeModule('mail', { stop: hang }),
      fakeModule('files', { stop: hang }),
    ],
    { steps: { serve: (host) => (void (f.host = host), hang) } },
  );
  await f.clock.advance(0);
  assert.equal(await daemon.need('engine'), 'ready');
  let over = false;
  const stop = daemon.stop().then(() => (over = true));
  assert.equal(told, 0);
  assert.equal(await daemon.need('engine'), 'off');
  await f.clock.advance(10_000);
  assert.ok(over, 'it takes no longer than 10 seconds');
  await stop;
  assert.deepEqual(flushed, ['engine']);
  assert.throws(() => f.host?.store.head());
  await f.start([]);
  assert.equal(f.host?.store.head().seq, 1);
});

test('stop.deadline: when everything hangs, each has its turn and the store is still closed in time', async (t) => {
  const f = fakeStart(t);
  const asked: string[] = [];
  const hanging = (name: string, core: boolean) =>
    fakeModule(name, { core, stop: () => (asked.push(name), new Promise<void>(() => undefined)) });
  const daemon = await f.start([
    hanging('a', true),
    hanging('b', true),
    hanging('c', false),
    hanging('d', false),
  ]);
  let over = false;
  void daemon.stop().then(() => (over = true));
  await f.clock.advance(10_000);
  assert.deepEqual([over, asked], [true, ['d', 'c', 'b', 'a']]);
  assert.throws(() => f.host?.store.head());
});

test('stop.deadline: what one has as its least is set aside, however many hang before it', async (t) => {
  const f = fakeStart(t);
  const began = f.clock.now();
  const given = new Map<string, number>();
  const hanging = (name: string) =>
    fakeModule(name, {
      core: true,
      stop: (until) => (given.set(name, until - f.clock.now()), new Promise<void>(() => undefined)),
    });
  const daemon = await f.start([
    { module: hanging('below') },
    { module: hanging('engine'), stopMs: 3_000 },
    ...Array.from({ length: 30 }, (_, n) => ({ module: hanging(`above ${n}`) })),
  ]);
  let over = 0;
  void daemon.stop().then(() => (over = f.clock.now() - began));
  await f.clock.advance(10_000);
  assert.ok(over > 0 && over <= 10_000, `${over} ms`);
  assert.ok((given.get('engine') ?? 0) >= 3_000, `${given.get('engine')} ms`);
  assert.deepEqual(
    [...given].filter(([, ms]) => ms < 100),
    [],
    'each has a turn of its own',
  );
  assert.equal(given.size, 32);
});

test('stop.deadline: a module has the time of what it has under way, and while it is idle the others have that time', async (t) => {
  const given = async (busyMs: number): Promise<Record<string, number>> => {
    const f = fakeStart(t);
    const had: Record<string, number> = {};
    const hangs = (name: string) => (until: number) => {
      had[name] = until - f.clock.now();
      return new Promise<void>(() => undefined);
    };
    const daemon = await f.start([
      fakeModule('calls', { stop: hangs('calls'), stopsFor: () => busyMs }),
      fakeModule('gateway', { core: true, stop: hangs('gateway') }),
    ]);
    const stopped = daemon.stop();
    await f.clock.advance(10_000);
    await stopped;
    return had;
  };
  const [busy, idle] = [await given(6000), await given(0)];
  assert.ok((busy['calls'] ?? 0) >= 6000, `${busy['calls']} ms`);
  assert.ok((idle['gateway'] ?? 0) >= (busy['gateway'] ?? 0) + 1000, JSON.stringify({ busy, idle }));
});

const ends = (m: DaemonModule): boolean => 'stop' in m;

test('stop.shipped: with every part that ships hanging, the engine has the time of a send and the whole is in time', async (t) => {
  const f = fakeStart(t);
  const began = f.clock.now();
  const given = new Map<string, number>();
  const hangs = (name: string) => (until: number) => {
    given.set(name, until - f.clock.now());
    return new Promise<void>(() => undefined);
  };
  const parts = shipped(f).filter(({ module }) => module.name !== 'store');
  const daemon = await f.start(
    parts.map(({ module, ...entry }) => ({
      ...entry,
      module: fakeModule(module.name, {
        core: module.core,
        ...(ends(module) ? { stop: hangs(module.name) } : {}),
      }),
    })),
    { steps: { serve: (host) => (void (f.host = host), () => new Promise(() => undefined)) } },
  );
  let over = 0;
  void daemon.stop().then(() => (over = f.clock.now() - began));
  await f.clock.advance(10_000);
  assert.ok(over > 0 && over <= 10_000, `${over} ms`);
  assert.throws(() => f.host?.store.head());
  assert.deepEqual(
    [...given.keys()].toSorted(),
    parts
      .filter((p) => ends(p.module))
      .map((p) => p.module.name)
      .toSorted(),
  );
  assert.ok((given.get('engine') ?? 0) >= 3000);
});
