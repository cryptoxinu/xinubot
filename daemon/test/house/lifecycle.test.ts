import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { MatterDriver } from '../../src/house/local/matter/driver.ts';
import { HouseProgram } from '../../src/house/local/program.ts';
import { Things } from '../../src/house/local/things.ts';
import { houseModule } from '../../src/house/module.ts';
import { FABRIC_SECRET } from '../../src/house/ports.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { FakeDriver, FakeHost } from './support/fake-house.ts';
import { lines, secrets } from './support/program.ts';

const silent = {
  open: () => () => undefined,
  ask: () => Promise.resolve(),
  hear: () => () => undefined,
};

function matter(dir: string, keys: ReturnType<typeof secrets>): MatterDriver {
  const clock = systemClock;
  return new MatterDriver({
    dir,
    clock,
    log: lines(),
    secrets: keys,
    things: new Things({ dir, clock }),
    dialer: {
      own: () => [],
      interface: () => null,
      isNear: () => false,
      udp: () => Promise.reject(new Error('no sockets in this house')),
    },
  });
}

test('house.lifecycle: a key read that ends after stop cannot resume storage or discovery', async (t) => {
  const dir = tempRoot(t);
  mkdirSync(dir);
  const keys = secrets();
  const read = Promise.withResolvers<Uint8Array>();
  const reading = Promise.withResolvers<void>();
  keys.secretRead = () => {
    reading.resolve();
    return read.promise;
  };
  const driver = matter(dir, keys);
  const next = new FakeDriver(new FakeClock());
  const started: string[] = [];
  next.start = () => Promise.resolve(void started.push('next driver'));
  const [stream, peer] = duplexPair();
  t.after(() => {
    stream.destroy();
    peer.destroy();
  });
  const program = new HouseProgram({
    stream,
    drivers: [driver, next],
    clock: systemClock,
    log: lines(),
    signs: {
      ...silent,
      open: () => {
        started.push('discovery');
        return () => undefined;
      },
    },
  });
  const starting = program.start();
  await reading.promise;
  await program.stop();
  read.resolve(Buffer.from('{}'));
  await starting;
  assert.deepEqual(started, []);
  assert.equal(driver.damaged, undefined);
  assert.deepEqual(readdirSync(dir), [], 'no lost-file marker from a late read');
});

test('house.lifecycle: stop drains migration and recovery writes already under way', async (t) => {
  for (const kind of ['lost', 'migration', 'copy', 'erase'])
    await t.test(kind, async (own) => {
      const dir = tempRoot(own);
      mkdirSync(dir);
      const keys = secrets();
      keys.held.set(FABRIC_SECRET, Buffer.from('{"controller":{"sessions":{"resumptionRecords":[]}}}'));
      if (kind === 'erase') writeFileSync(join(dir, 'matter.going'), '');
      if (kind === 'migration' || kind === 'copy')
        writeFileSync(join(dir, kind === 'copy' ? 'matter.json.last' : 'matter.json'), '{}');
      const writing = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const store = keys.secretStore;
      const events: string[] = [];
      keys.secretStore = async (name, value) => {
        writing.resolve();
        await release.promise;
        await store(name, value);
        events.push(name);
      };
      const driver = matter(dir, keys);
      const starting = driver.start();
      await writing.promise;
      const stopping = driver.stop().then(() => events.push('stopped'));
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(events, []);
      release.resolve();
      await Promise.all([starting, stopping]);
      assert.deepEqual(
        events,
        kind === 'erase' ? [FABRIC_SECRET, 'house.link.lost', 'stopped'] : [FABRIC_SECRET, 'stopped'],
      );
      assert.equal(driver.damaged, undefined);
      if (kind === 'lost') assert.deepEqual(readdirSync(dir), []);
    });
});

test('house.lifecycle: an aborted pairing still owns its turn until the driver finishes', async (t) => {
  const dir = tempRoot(t);
  mkdirSync(dir);
  const keys = secrets();
  const reading = Promise.withResolvers<void>();
  const read = Promise.withResolvers<null>();
  keys.secretRead = () => {
    reading.resolve();
    return read.promise;
  };
  const driver = matter(dir, keys);
  const stop = new AbortController();
  const pairing = assert.rejects(driver.pair(null, { code: '34970112332' }, stop.signal));
  await reading.promise;
  stop.abort();
  await assert.rejects(driver.forget(new AbortController().signal), /no_answer/);
  const stopping = driver.stop();
  read.resolve(null);
  await Promise.all([pairing, stopping]);
  assert.equal(keys.held.size, 0);
});

test('house.lifecycle: pairing is refused while forgetting waits for its last write', async (t) => {
  const dir = tempRoot(t);
  mkdirSync(dir);
  const keys = secrets();
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const store = keys.secretStore;
  keys.secretStore = async (name, value) => {
    if (name === 'house.link.lost') {
      writing.resolve();
      await release.promise;
    }
    await store(name, value);
  };
  const driver = matter(dir, keys);
  const signal = new AbortController().signal;
  const removing = driver.forget(signal);
  const pair = () => driver.pair(null, { code: '34970112332' }, signal);
  await assert.rejects(pair(), /no_answer/);
  await writing.promise;
  await assert.rejects(pair(), /no_answer/);
  const stopped = driver.stop();
  const pending = await Promise.race([
    stopped.then(() => false),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(true))),
  ]);
  release.resolve();
  assert.equal(await removing, 0);
  await stopped;
  assert.ok(pending, 'shutdown must wait for the final removal write');
});

test('house.lifecycle: signed removal clears both retained keys with no devices or files', async (t) => {
  const keys = secrets();
  const names = [FABRIC_SECRET, 'house.link.lost'];
  for (const name of names) keys.held.set(name, Buffer.from('{}'));
  const d = await wholeDaemon(t, [], {
    swap(m, root) {
      if (m.name !== 'house') return m;
      const dir = join(root, 'house');
      const host = new FakeHost(
        'home',
        systemClock,
        ({ stream }) =>
          new HouseProgram({
            stream,
            drivers: [matter(dir, keys)],
            signs: silent,
            clock: systemClock,
            log: lines(),
          }),
      );
      return houseModule({ dir: dataDir(root), host });
    },
  });
  await d.host.need('house');
  const house = d.host.port('house');
  d.store.tx((x) => house.confirm(x, 'home'));
  await house.keeper.settle();
  const dir = join(d.root, 'house');
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(d.rows('SELECT id FROM house_devices'), []);
  const authority = d.phone.own({ kind: 'house_remove' }) as unknown as JsonObject;
  assert.deepEqual(await d.phone.change('POST', '/house/remove', { authority }), { unanswered: 0 });
  assert.deepEqual(
    names.map((name) => keys.held.get(name)?.byteLength),
    [0, 0],
  );
  assert.deepEqual(d.rows('SELECT kind FROM house_doing'), []);
});
