import assert from 'node:assert/strict';
import { Socket } from 'node:net';
import { type TestContext, test } from 'node:test';
import type { RouteId } from '@xinu/proto';
import type { DaemonModule, Host, Steps } from '../../src/host.ts';
import type { AuditSink } from '../../src/ports.ts';
import { Registry } from '../../src/registry.ts';
import { mount, routes } from '../../src/routes.ts';
import { DevAuditSink } from '../support/dev-audit.ts';
import { settle } from '../support/fake-clock.ts';
import { fakeModule, fakeStart } from '../support/fake-start.ts';
import { codeIs } from '../support/temp-store.ts';

declare module '../../src/host.ts' {
  interface PortMap {
    testAudit: AuditSink;
    testLeft: string[];
    testRight: string[];
    testNobody: string[];
  }
}

const tools = new Registry<string, unknown>('tool');
const hooks = new Registry<string, unknown>('hook');
const jobs = new Registry<string, unknown>('job');
const floors = new Registry<string, unknown>('floor');
const connectors = new Registry<string, unknown>('connector');
const ROUTE: RouteId = 'POST /threads';
const handler = { handle: () => ({ status: 200, response: {} }) };

/** The start is refused with a message that holds all of `words`, nothing listens, and the next start is clean. */
async function refused(
  t: TestContext,
  modules: DaemonModule[],
  words: string[],
  o: { steps?: Partial<Steps>; buildKind?: 'release' } = {},
): Promise<void> {
  const f = fakeStart(t);
  let late = false;
  const watch = fakeModule('watch', { work: () => Promise.resolve(void (late = true)) });
  await assert.rejects(f.start([...modules, watch], o), (e: Error) => {
    for (const w of words) assert.ok(e.message.includes(w), `${e.message} | ${w}`);
    return true;
  });
  await f.clock.advance(120_000);
  assert.deepEqual([f.serving, late], [false, false]);
  assert.ok(f.lines.some((l) => l.includes('start.failed')));
  // The lock and the database were let go.
  await (await f.start([])).stop();
}

test('start.order: the eight steps, with one open and one migration, also after a restore', async (t) => {
  const f = fakeStart(t);
  const told = (what: string) => () => void f.told.push(what);
  const part = (name: string, core: boolean): DaemonModule =>
    fakeModule(name, {
      core,
      wire: told(`wire ${name}`),
      ...(core ? { reconcile: () => Promise.resolve(told(`reconcile ${name}`)()) } : {}),
      work: () => Promise.resolve(told(`work ${name}`)()),
      stop: () => Promise.resolve(told(`stop ${name}`)()),
    });
  const parts = [part('one', true), part('mail', false), part('two', true)];
  const steps = [
    ...['guard', 'helper', 'restore', 'store', 'open', 'wire one', 'wire mail', 'wire two'],
    ...['reconcile one', 'reconcile two', 'serve', 'work one', 'work two', 'work mail'],
  ];
  const stops = ['stop serving', 'stop two', 'stop mail', 'stop one'];
  for (const migrated of [true, false]) {
    f.told.length = 0;
    f.lines.length = 0;
    const daemon = await f.start(parts);
    await f.clock.advance(60_000);
    assert.deepEqual(f.told, steps);
    await daemon.stop();
    assert.deepEqual(f.told, [...steps, ...stops]);
    const lines = f.lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(
      lines.filter((l) => l['event'] === 'start.step').map((l) => l['step']),
      ['guard', 'helper', 'restore', 'store', 'wire', 'reconcile', 'serve', 'work'],
    );
    const opened = lines.filter((l) => l['event'] === 'store.opened');
    assert.deepEqual(
      opened.map((l) => l['from'] === 0),
      [migrated],
    );
  }
});

test('start.closed: after wiring a tool, a route, a hook, a job, a floor and a port are each refused', async (t) => {
  const f = fakeStart(t);
  let host: Host | undefined;
  await f.start([
    fakeModule('early', {
      wire: (h) => {
        host = h;
        for (const r of [tools, hooks, jobs, floors, connectors]) r.add('mine', {});
        mount(ROUTE, handler);
        h.provide('testLeft', []);
      },
      // From a timer, as a module that forgot itself would do it.
      work: (h) =>
        Promise.resolve(void h.clock.setTimer(1000, () => (late = attempts.map((fn) => outcome(fn))))),
    }),
  ]);
  const h = host;
  assert.ok(h !== undefined);
  const attempts = [
    ...[tools, hooks, jobs, floors, connectors].map((r) => () => r.add('late', {})),
    () => mount('POST /pause', handler),
    () => h.provide('testRight', []),
    () => h.extend('testLeft', () => undefined),
  ];
  const outcome = (fn: () => void): string => {
    try {
      fn();
      return 'taken';
    } catch (e) {
      return codeIs('conflict')(e) ? 'refused' : 'another error';
    }
  };
  let late: string[] = [];
  await f.clock.advance(61_000);
  assert.deepEqual(
    late,
    attempts.map(() => 'refused'),
  );
  assert.deepEqual([tools.keys(), routes.keys()], [['mine'], [ROUTE]]);
  assert.deepEqual(
    [h.moduleOf('connector', 'mine'), h.moduleOf('job', 'mine'), h.moduleOf('port', 'testLeft')],
    ['early', 'early', 'early'],
  );
  assert.deepEqual([h.moduleOf('job', 'late'), h.moduleOf('port', 'testNobody')], [null, null]);
});

test('start.closed: two modules that extend each other both arrive, in either order', async (t) => {
  const left = fakeModule('left', {
    requires: ['testLeft', 'testRight'],
    wire: (h) => {
      h.provide('testLeft', []);
      h.extend('testRight', (p) => p.push('from left'));
      h.extend('testNobody', () => assert.fail('nobody provides it'));
    },
  });
  const right = fakeModule('right', {
    wire: (h) => {
      h.provide('testRight', []);
      h.extend('testLeft', (p) => {
        p.push('from right');
        tools.add('of right', {});
      });
    },
  });
  for (const parts of [
    [left, right],
    [right, left],
  ]) {
    const f = fakeStart(t);
    const daemon = await f.start(parts);
    assert.deepEqual([f.host?.port('testLeft'), f.host?.port('testRight')], [['from right'], ['from left']]);
    assert.equal(f.host?.optional('testNobody'), null);
    assert.equal(tools.moduleOf('of right'), 'right');
    await daemon.stop();
  }
});

test('start.closed: settled answers ready, or off after a first try that failed', async (t) => {
  const f = fakeStart(t);
  await f.start([
    fakeModule('good', { work: () => Promise.resolve() }),
    fakeModule('bad', { work: () => Promise.reject(new Error('no')) }),
    fakeModule('idle'),
  ]);
  const settled = f.host?.settled(['good', 'bad', 'idle', 'store']);
  await f.clock.advance(60_000);
  assert.deepEqual(await settled, { good: 'ready', bad: 'off', idle: 'ready', store: 'ready' });
  await assert.rejects(f.host?.settled(['nobody']) ?? Promise.resolve(), codeIs('not_found'));
});

test('start.missing_port: a missing port, a second owner and a stand-in stop the start by name', async (t) => {
  const left = (name: string): DaemonModule =>
    fakeModule(name, { core: true, wire: (h) => h.provide('testLeft', []) });
  await refused(
    t,
    [fakeModule('needy', { core: true, requires: ['testNobody'] })],
    ['step wire', 'needy', 'testNobody'],
  );
  await refused(t, [left('first'), left('second')], ['step wire', 'first', 'second', 'testLeft']);
  await refused(t, [left('same'), left('same')], ['same', 'twice']);
  const audit = fakeModule('policy', { core: true, wire: (h) => h.provide('testAudit', new DevAuditSink()) });
  await refused(t, [audit], ['policy', 'testAudit', 'stand-in'], { buildKind: 'release' });
  await (await fakeStart(t).start([audit])).stop();
  const twice = (name: string): DaemonModule =>
    fakeModule(name, { core: true, wire: () => mount(ROUTE, handler) });
  await refused(t, [twice('one'), twice('two')], ['one', 'two', ROUTE]);
});

test('start.core_fails: a failure before serving leaves nothing listening and names the step', async (t) => {
  const no = (): never => {
    throw new Error('the words of the owner');
  };
  for (const name of ['guard', 'helper', 'restore', 'store', 'serve'] as const) {
    await refused(t, [], [`step ${name}`, 'Error'], { steps: { [name]: no } });
  }
  const undone: string[] = [];
  await refused(t, [], ['step serve'], {
    steps: { helper: () => () => void undone.push('helper'), serve: no },
  });
  assert.deepEqual(undone, ['helper']);
});

test('start.core_fails: a module that fails before serving is named, and its message is not repeated', async (t) => {
  const bad = (o: Partial<DaemonModule>): DaemonModule[] => [
    fakeModule('fine'),
    fakeModule('broken', { core: true, ...o }),
  ];
  const no = (): never => {
    throw new Error('the words of the owner');
  };
  const wire = ['step wire', 'broken'];
  await refused(t, bad({ wire: no }), [...wire, 'it failed with Error']);
  await refused(t, bad({ wire: (h) => void h.store }), wire);
  await refused(t, bad({ wire: (h) => void h.port('blobs') }), wire);
  await refused(t, bad({ wire: () => void new Socket().connect(1) }), [...wire, 'network']);
  await refused(t, bad({ wire: () => void fetch('http://127.0.0.1:1') }), [...wire, 'network']);
  await refused(t, bad({ wire: () => Promise.resolve() as unknown as void }), [...wire, 'synchronous']);
  await refused(t, bad({ wire: (h) => h.extend('blobs', no) }), wire);
  await refused(t, bad({ reconcile: () => Promise.reject(new Error('x')) }), [
    ...['step reconcile', 'broken'],
  ]);
  const later = async (): Promise<void> => {
    await settle();
    await fetch('http://127.0.0.1:1');
  };
  await refused(t, bad({ reconcile: later }), ['step reconcile', 'broken', 'network']);
  const own = globalThis.fetch;
  await fakeStart(t).start([fakeModule('fine', { core: true, reconcile: settle })]);
  assert.equal(globalThis.fetch, own);
  await refused(t, bad({ core: false, reconcile: () => Promise.resolve() }), [
    ...[...wire, 'only a core module'],
  ]);
});

test('start.part_fails: a part that is not core and cannot be wired is left out with its ports, and so is what requires it', async (t) => {
  const f = fakeStart(t);
  let host!: Host;
  const seen: string[] = [];
  const no = (): never => {
    throw new Error('the words of the owner');
  };
  const modules = [
    fakeModule('heart', {
      core: true,
      wire(h) {
        host = h;
        h.provide('testLeft', seen);
      },
    }),
    fakeModule('torn', {
      wire(h) {
        h.provide('testNobody', 1 as never);
        h.extend('testLeft', (list) => list.push('torn'));
        no();
      },
    }),
    fakeModule('needy', {
      requires: ['testNobody'],
      wire: (h) => h.extend('testLeft', (l) => l.push('needy')),
    }),
    fakeModule('whole', { wire: (h) => h.extend('testLeft', (l) => l.push('whole')) }),
  ];
  const running = await f.start(modules, { mayBeShort: true });
  assert.deepEqual(seen, ['whole'], 'nobody works with half of a part');
  assert.deepEqual(host.without(), ['torn', 'needy']);
  assert.equal(host.optional('testNobody'), null);
  assert.throws(() => host.port('testNobody'), /Not available now: torn is off/);
  assert.equal(await host.need('torn'), 'off');
  const off = running.health().filter((h) => h.isOut === true);
  assert.deepEqual(
    off.map((h) => [h.module, h.state]),
    [
      ['torn', 'degraded'],
      ['needy', 'degraded'],
    ],
  );
  assert.ok(!JSON.stringify([off, f.lines]).includes('the words of the owner'));
  await running.stop();
});
