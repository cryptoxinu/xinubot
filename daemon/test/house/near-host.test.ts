import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, createConnection } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { type TestContext, test } from 'node:test';
import type { HelperMethod, HelperParams, HelperResults } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import type { HelperClient } from '../../src/helper/client.ts';
import { HOUSE, houseHost } from '../../src/helper/house-host.ts';
import { nearDoor, nearHost } from '../../src/helper/near-host.ts';
import { houseCard } from '../../src/house/cards.ts';
import { keepOwn, ownDescription } from '../../src/house/describe/own.ts';
import { PROVEN, houseModule } from '../../src/house/module.ts';
import { askOnce, noteGoes } from '../../src/house/near-places.ts';
import { type Aim, type Asked, Nears } from '../../src/house/nears.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { app } from '../support/connections-journey.ts';
import { onEnd } from '../support/on-end.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { but, describe, says, services, takesAway } from './support/own.ts';
import { lines } from './support/program.ts';

const HOME = 'h'.repeat(43);
const AT = { mark: HOME, turn: 0 };

/** Does for `xinu-near` what Xinu Host does, with the same descriptors, and starts the program that ships. No sandbox. */
class XinuHost {
  readonly running = new Map<number, ChildProcess>();
  readonly attempts: number[] = [];
  readonly finished: number[] = [];
  readonly started: { slot: number; port: number }[] = [];
  /** The door at which it says the word, in place of the one of the slot. */
  door = (slot: number): string => nearDoor(slot);
  refuses: XinuError | null = null;
  readonly client: Pick<HelperClient, 'call'>;
  readonly #run: string;

  constructor(t: TestContext, run: string) {
    this.#run = run;
    this.client = {
      call: async <M extends HelperMethod>(m: M, p: HelperParams[M]) => {
        if (m === 'near.start') await this.#start(p as HelperParams['near.start']);
        else if (m === 'near.connect') {
          const { slot, id, address } = p as HelperParams['near.connect'];
          this.attempts.push(id);
          const child = this.running.get(slot) ?? assert.fail('no child');
          const port = this.started.findLast((s) => s.slot === slot)?.port ?? assert.fail('no port');
          const connected = createConnection(port, address);
          await once(connected, 'connect');
          child.send({ id }, connected);
          return { state: 'connected' } as HelperResults[M];
        } else if (m === 'near.finish') this.finished.push((p as HelperParams['near.finish']).id);
        else if (m === 'near.stop') await this.#stop((p as HelperParams['near.stop']).slot);
        else throw new XinuError('unsupported', `${m} is not here`);
        return { ok: true } as HelperResults[M];
      },
    };
    onEnd(t, async () => {
      for (const slot of [...this.running.keys()]) await this.#stop(slot);
    });
  }
  async #start({ slot, port, word, mark }: HelperParams['near.start']): Promise<void> {
    await this.#stop(slot);
    if (this.refuses !== null) throw this.refuses;
    if (mark !== HOME) throw new XinuError('conflict', 'this Mac stands in another network');
    const socket = createConnection(join(this.#run, this.door(slot)));
    await once(socket, 'connect');
    await new Promise<void>((resolve) => socket.write(`${word}\n`, () => resolve()));
    const main = join(import.meta.dirname, '../../src/house/near/main.ts');
    const child = spawn(process.execPath, [main, '--port', String(port), '--simulated'], {
      ...{ stdio: ['ignore', 'ignore', 'ignore', socket, 'ipc'], env: {} },
    });
    socket.destroy();
    child.send({ waysOut: ['127.0.0.254'] });
    this.running.set(slot, child);
    this.started.push({ slot, port });
  }
  async #stop(slot: number): Promise<void> {
    const child = this.running.get(slot);
    this.running.delete(slot);
    if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const gone = once(child, 'exit');
    child.kill('SIGTERM');
    await gone;
  }
}

function made(t: TestContext) {
  const run = join(tempRoot(t), 'run');
  mkdirSync(run, { recursive: true, mode: 0o700 });
  const xinu = new XinuHost(t, run);
  const side = nearHost({ client: xinu.client, run });
  const log = lines();
  const nears = new Nears({ host: side, clock: systemClock, log: () => log, home: () => AT });
  onEnd(t, () => nears.end());
  return { run, xinu, side, nears };
}
/** A thing at home, which says its name. */
async function thing(t: TestContext, name: string): Promise<number> {
  const server = createServer((_, r) => void r.end(name));
  onEnd(t, () => void server.close());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}
const ASKED: Asked = {
  ...{ address: '127.0.0.1', interface: 'simulated', method: 'GET', path: '/' },
  ...{ headers: [], body: null },
};
const aim = (port: number): Aim => ({ port, home: AT, until: Infinity, last: () => 'go' });
const isAway = (e: unknown): boolean => e instanceof XinuError && e.code === 'house_away';

test('house.near.host: each read and write gets its own connection in the same warm program', async (t) => {
  const { xinu, nears } = made(t);
  const port = await thing(t, 'one');
  const check = {
    question: ASKED,
    accept: (a: unknown) => {
      assert.ok(a);
    },
  };
  for (const checks of [[check], []]) {
    const start = systemClock.elapsed();
    const a = await nears.ask('a', { ...aim(port), checks }, ASKED);
    assert.ok(a !== 'again' && 'status' in a && a.status === 200);
    if (checks.length === 0)
      t.diagnostic(`Warm request over local IPC took ${Math.ceil(systemClock.elapsed() - start)} ms`);
  }
  assert.equal(xinu.started.length, 1);
  assert.deepEqual(xinu.attempts, [1, 2, 3]);
  assert.deepEqual(xinu.finished, xinu.attempts);
});

test('house.near.host: the daemon checks the address before connecting and again before handing over a key', async (t) => {
  const { xinu, nears } = made(t);
  const port = await thing(t, 'one');
  assert.equal(await nears.ask('a', { ...aim(port), fresh: () => 'again' }, ASKED), 'again');
  assert.equal(xinu.attempts.length, 0);
  assert.equal(await nears.ask('a', { ...aim(port), last: () => 'again' }, ASKED), 'again');
  assert.deepEqual(xinu.finished, [2]);
  const answer = await nears.ask('a', aim(port), ASKED);
  assert.ok(answer !== 'again' && 'status' in answer && answer.status === 200);
  assert.deepEqual(xinu.finished, [2, 3]);
  assert.equal(xinu.started.length, 1);
});

test('house.near.host: each thing gets a program of its own over a way in of its own, and none stays open', async (t) => {
  const { run, xinu, nears } = made(t);
  const [one, two] = [await thing(t, 'one'), await thing(t, 'two')];
  const said = await Promise.all([nears.ask('a', aim(one), ASKED), nears.ask('b', aim(two), ASKED)]);
  assert.deepEqual(
    said.map((a) =>
      a === 'again' ? a : 'failed' in a ? a.failed : Buffer.from(a.body, 'base64').toString(),
    ),
    ['one', 'two'],
  );
  const bySlot = xinu.started.toSorted((a, b) => a.slot - b.slot);
  assert.deepEqual(bySlot, [
    { slot: 1, port: one },
    { slot: 2, port: two },
  ]);
  for (const slot of [1, 2]) assert.equal(existsSync(join(run, nearDoor(slot))), false);
  const [first, second] = [xinu.running.get(1), xinu.running.get(2)];
  await nears.leave('a');
  assert.ok(first?.exitCode === 0 || first?.signalCode !== null, 'its program has ended');
  assert.equal(second?.exitCode, null, 'the other one goes on');
  await nears.end();
  assert.deepEqual([...xinu.running.keys()], []);
});

test('house.near.host: who does not say the word gets no way in, and a start that is refused or given up leaves none', async (t) => {
  const { run, xinu, side } = made(t);
  const door = join(run, nearDoor(1));
  xinu.refuses = new XinuError('unsupported', 'this build cannot start it');
  await assert.rejects(side.start(1, 80, HOME), /cannot start it/);
  assert.equal(existsSync(door), false);

  xinu.refuses = null;
  await assert.rejects(side.start(1, 80, 'o'.repeat(43)), /another network/);
  assert.equal(existsSync(door), false);
  const waits = Promise.withResolvers<void>();
  const slow = nearHost({ run, client: { call: () => waits.promise as never } });
  const start = slow.start(1, 80, HOME);
  const refused = assert.rejects(start, isAway);
  while (!existsSync(door)) await new Promise((resolve) => setImmediate(resolve));
  const stranger = createConnection(door);
  stranger.on('error', () => undefined).resume();
  const isShut = once(stranger, 'close');
  await once(stranger, 'connect');
  stranger.write(`${'x'.repeat(43)}\n`);
  await isShut;
  assert.equal(statSync(door).mode & 0o777, 0o600);
  const stop = slow.stop(1);
  await refused;
  assert.equal(existsSync(door), false);
  waits.resolve();
  await stop;
});

test('house.handed: a stop gives up a start at every point of its way, for the house and for a thing at home', async (t) => {
  const run = join(tempRoot(t), 'run');
  mkdirSync(run, { recursive: true, mode: 0o700 });
  /** An Xinu Host that says the word and then never answers. */
  const slow = (name: string) => {
    const calls: string[] = [];
    const said = Promise.withResolvers<Duplex>();
    const call = async (m: string, p: { word?: string }): Promise<unknown> => {
      calls.push(m);
      if (p.word === undefined) return { ok: true };
      const c = createConnection(join(run, name));
      c.on('error', () => undefined).resume();
      await once(c, 'connect');
      c.write(`${p.word}\n`, () => said.resolve(c));
      return new Promise(() => undefined);
    };
    return { calls, said: said.promise, client: { call: call as never, handle: () => undefined } };
  };
  const sides = [
    (x: ReturnType<typeof slow>) => {
      const side = houseHost({ client: x.client, run, log: () => lines() });
      return { start: () => side.start(HOME), stop: () => side.stop() };
    },
    (x: ReturnType<typeof slow>) => {
      const side = nearHost({ client: x.client, run });
      return { start: () => side.start(1, 80, HOME), stop: () => side.stop(1) };
    },
  ];
  for (const [i, name] of [HOUSE, nearDoor(1)].entries()) {
    const what = i === 0 ? 'house' : 'near';
    // Before the door is open: nobody is asked to start anything.
    const first = slow(name);
    const early = sides[i]?.(first) ?? assert.fail('there are two');
    const refused = assert.rejects(early.start(), isAway);
    await early.stop();
    await refused;
    assert.deepEqual([first.calls, existsSync(join(run, name))], [[`${what}.stop`], false]);

    // After the word: its connection ends with it.
    const second = slow(name);
    const late = sides[i]?.(second) ?? assert.fail('there are two');
    const over = assert.rejects(late.start(), isAway);
    const theirs = await second.said;
    const isShut = once(theirs, 'close');
    // Whoever comes after it is read after it, so the word is read once this one is sent away.
    const stranger = createConnection(join(run, name));
    stranger.on('error', () => undefined).resume();
    stranger.write(`${'x'.repeat(43)}\n`);
    await once(stranger, 'close');
    await late.stop();
    await Promise.all([over, isShut]);
    assert.deepEqual([second.calls, existsSync(join(run, name))], [[`${what}.start`, `${what}.stop`], false]);
  }
});

test('daemon.house_near: with the switch off a connector for one thing at home is not open yet, and nobody is asked to sign one', async (t) => {
  PROVEN.near = false;
  t.after(() => (PROVEN.near = true));
  const origin = 'near:wled:aabbccddeeff';
  const d = await wholeDaemon(t, [describe(but({ origin })), says('It is not open yet.')], {
    // Xinu Host is there, as in a release, and no simulated house.
    swap: (m, root) => (m.name === 'house' ? houseModule({ dir: dataDir(root), host: AWAY }) : m),
  });
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'I have a lamp on my desk.'), 'succeeded', d.lines.slice(-8).join(''));
  assert.match(d.host.port('house').whyNoConnector('wled:aabbccddeeff') ?? '', /is not open in this version/);
  assert.ok(!d.mac.calls.some((c) => c.method.startsWith('near.')));
  assert.doesNotMatch(JSON.stringify(d.server.calls()), /\(near:wled:/, 'and no bot is taught to write one');

  // One that was signed where it was open is not offered here. What it has can be taken away, and nothing is asked.
  d.store.tx((x) => keepOwn(x, ownDescription(but({})), { action: 'act_1', now: 1 }));
  const a = app(d.phone);
  const { id } = await a.add('house_maker.own_halden', 'personal');
  d.store.tx((x) => {
    x.prepare("DELETE FROM meta WHERE key = 'house_connector:own_halden'").run([]);
    keepOwn(x, ownDescription(but({ origin })), { action: 'act_2', now: 2, said: 'Lamp' });
  });
  assert.deepEqual(await services(d), []);
  assert.notEqual(await a.view(id), undefined, 'its account is still shown');
  // Where it was open it was connected, its thing had an address, and the owner a question about another one.
  d.store.tx((x) =>
    x
      .prepare("UPDATE accounts SET config = json_set(config, '$.connection.inForce', 1) WHERE id = ?")
      .run([id]),
  );
  const at = { thing: 'wled:aabbccddeeff', mark: 'home', now: d.host.clock.now() };
  const ask = { line: 'Is it still yours?', parts: [], ask: { kind: 'do' as const, parts: [], set: [] } };
  const card = d.store.tx((x) => {
    noteGoes(x, { ...at, place: 'one' });
    const id = x.putCard({ kind: 'house', threadId: thread, createdBy: 'engine', ...houseCard(x, ask) });
    askOnce(x, { ...at, place: 'other' }, () => id);
    return id;
  });
  await takesAway(d, id);
  assert.equal(d.rows('SELECT state FROM cards WHERE id = ?', card)[0]?.['state'], 'superseded');
  assert.deepEqual(d.rows("SELECT key FROM meta WHERE key GLOB 'house_near:*'"), []);
});
const AWAY = {
  mark: () => Promise.resolve(null),
  onMark: () => undefined,
  start: () => Promise.reject(new XinuError('house_not_home', 'not at home')),
  stop: () => Promise.resolve(),
};
