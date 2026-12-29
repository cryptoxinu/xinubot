import assert from 'node:assert/strict';
import { test } from 'node:test';
import { XinuError } from '../../src/errors.ts';
import type { DaemonModule, Try } from '../../src/host.ts';
import { settle } from '../support/fake-clock.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { codeIs } from '../support/temp-store.ts';

const MINUTE = 60_000;
const hang = (): Promise<never> => new Promise(() => undefined);

test('start.isolated: a module that throws or hangs is off with its reason, and is tried after 1, 5 and 30 minutes', async (t) => {
  const full = (): Promise<never> => Promise.reject(new XinuError('disk_low', 'the disk is full'));
  for (const [work, why, code] of [
    [() => Promise.reject(new Error('the words of the owner')), 'broken is off: it failed with Error.', null],
    [hang, 'broken is off: it did not start within 10 seconds.', 'timeout'],
    [full, 'broken is off: the disk is full.', 'disk_low'],
  ] as const) {
    const f = fakeStart(t);
    const tries: number[] = [];
    const began = f.clock.now();
    const daemon = await f.start([
      fakeModule('broken', {
        work: () => {
          tries.push(f.clock.now());
          return work();
        },
      }),
      fakeModule('fine', { work: () => Promise.resolve() }),
    ]);
    assert.ok(f.serving && f.clock.now() - began < 3000);
    assert.deepEqual(daemon.health(), [
      { module: 'store', state: 'ready' },
      { module: 'broken', state: 'starting' },
      { module: 'fine', state: 'starting' },
    ]);
    await f.clock.advance(MINUTE - 1);
    assert.deepEqual(daemon.health().slice(1), [
      { module: 'broken', state: 'degraded', reason: why, ...(code === null ? {} : { code }) },
      { module: 'fine', state: 'ready' },
    ]);
    assert.ok(!f.lines.join('').includes('words of the owner'));
    assert.equal(await daemon.need('broken'), 'off');
    assert.equal(tries.length, 1);
    await f.clock.advance(100 * MINUTE);
    const slow = work === hang ? 10_000 : 0;
    const waits = tries.slice(1).map((at, i) => at - (tries[i] ?? 0) - slow);
    assert.deepEqual(
      waits.slice(0, 4),
      [1, 5, 30, 30].map((m) => m * MINUTE),
    );
    await daemon.stop();
    const count = tries.length;
    await f.clock.advance(100 * MINUTE);
    assert.equal(tries.length, count);
  }
});

test('start.isolated: core modules begin first, the others over the first minute, and at once what is needed or says so', async (t) => {
  const f = fakeStart(t);
  const began = f.clock.now();
  const at = new Map<string, number>();
  const work = (name: string) => () => {
    assert.ok(!at.has(name), `${name} began twice`);
    at.set(name, f.clock.now() - began);
    return Promise.resolve();
  };
  const names = ['a', 'b', 'c', 'd'];
  const daemon = await f.start([
    ...names.map((n) => fakeModule(n, { work: work(n) })),
    { module: fakeModule('line', { work: work('line') }), atOnce: true },
    fakeModule('engine', { core: true, work: work('engine') }),
  ]);
  await f.clock.advance(0);
  assert.deepEqual(Object.fromEntries(at), { engine: 0, a: 0, line: 0 });
  // As a tool call does it, through the host. Two at once make one try.
  assert.deepEqual(await Promise.all([f.host?.need('d'), daemon.need('d')]), ['ready', 'ready']);
  assert.equal(at.get('d'), 0);
  await f.clock.advance(MINUTE);
  assert.deepEqual(Object.fromEntries(at), {
    engine: 0,
    a: 0,
    b: MINUTE / 5,
    c: (2 * MINUTE) / 5,
    d: 0,
    line: 0,
  });
  assert.deepEqual(f.host?.health(), daemon.health());
  await assert.rejects(async () => daemon.need('nobody'), codeIs('not_found'));
});

test('start.isolated: a module that works again is ready, and its waits begin anew', async (t) => {
  const f = fakeStart(t);
  let failing = true;
  const tries: Try[] = [];
  const daemon = await f.start([
    fakeModule('flaky', {
      work: (_, tried) => {
        tries.push(tried);
        return failing ? Promise.reject(new Error('no')) : Promise.resolve();
      },
    }),
  ]);
  await f.clock.advance(0);
  failing = false;
  await f.clock.advance(MINUTE);
  assert.deepEqual(daemon.health()[1], { module: 'flaky', state: 'ready' });
  assert.deepEqual(
    tries.map((x) => [x.gen, x.live(), x.signal.aborted]),
    [
      [1, false, true],
      [2, true, false],
    ],
  );
  assert.equal(await daemon.need('flaky'), 'ready');
});

test('start.isolated: the code of an old failure goes with it when the next one has none', async (t) => {
  const f = fakeStart(t);
  const fails = [new XinuError('disk_low', 'the disk is full'), new Error('no')];
  const daemon = await f.start([
    fakeModule('flaky', { work: () => Promise.reject(fails.shift() ?? new Error('no')) }),
  ]);
  await f.clock.advance(0);
  assert.equal(daemon.health()[1]?.code, 'disk_low');
  await f.clock.advance(MINUTE);
  assert.deepEqual(daemon.health()[1], {
    ...{ module: 'flaky', state: 'degraded', reason: 'flaky is off: it failed with Error.' },
  });
});

test('start.late_answer: the answer of an old try writes nothing', async (t) => {
  const f = fakeStart(t);
  const answers: (() => void)[] = [];
  const wrote: number[] = [];
  const daemon = await f.start([
    fakeModule('slow', {
      work: async (h, tried) => {
        await new Promise<void>((resolve) => answers.push(resolve));
        if (!tried.live()) return;
        h.store.tx((tx) => tx.append({ type: 'system.paused', payload: { by: `try ${tried.gen}` } }));
        wrote.push(tried.gen);
      },
    }),
  ]);
  await f.clock.advance(10_000);
  assert.equal(daemon.health()[1]?.state, 'degraded');
  await f.clock.advance(MINUTE);
  assert.equal(answers.length, 2);
  answers[0]?.();
  await settle();
  assert.deepEqual([wrote, f.host?.store.head().seq], [[], 0]);
  // The late answer has not made the module ready either.
  assert.equal(daemon.health()[1]?.state, 'degraded');
  answers[1]?.();
  await settle();
  assert.deepEqual([wrote, daemon.health()[1]?.state], [[2], 'ready']);
});

test('start.paused: only backup, renewal and housekeeping begin, and the rest on resume', async (t) => {
  const f = fakeStart(t);
  const began: string[] = [];
  const part = (name: string, o: Partial<DaemonModule> = {}): DaemonModule =>
    fakeModule(name, { ...o, work: () => Promise.resolve(void began.push(name)) });
  const kept = ['backup', 'renewal', 'housekeeping'];
  const list = [
    part('engine', { core: true }),
    part('mail'),
    ...kept.map((name) => ({ module: part(name), whenPaused: true as const })),
    fakeModule('idle'),
  ];
  const first = await f.start(list);
  f.store?.bumpEpoch('restore', 5);
  await first.stop();
  began.length = 0;

  const daemon = await f.start(list);
  assert.ok(f.serving);
  await f.clock.advance(100 * MINUTE);
  assert.deepEqual(began, kept);
  assert.deepEqual(
    daemon.health().map((h) => h.state),
    ['ready', 'starting', 'starting', 'ready', 'ready', 'ready', 'ready'],
  );
  // The owner must reach the core while paused, or nothing could be resumed. Reconciling has made it fit for that.
  assert.equal(await daemon.need('engine'), 'ready');
  await assert.rejects(async () => daemon.need('mail'), codeIs('paused'));
  assert.deepEqual(began, kept);

  // The engine says so in an event; nobody has to tell the host.
  f.host?.store.tx((tx) => {
    tx.prepare("UPDATE meta SET value = '0' WHERE key = 'paused'").run();
    tx.append({ type: 'system.resumed', payload: { by: 'owner' } });
  });
  await f.clock.advance(MINUTE);
  daemon.resume();
  await f.clock.advance(MINUTE);
  assert.deepEqual(began, [...kept, 'engine', 'mail']);
});
