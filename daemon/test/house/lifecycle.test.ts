import assert from 'node:assert/strict';
import { mkdirSync, readdirSync } from 'node:fs';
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
