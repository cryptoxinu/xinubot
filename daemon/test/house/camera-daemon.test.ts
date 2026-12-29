import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseFrame, HouseLookAnswer, HouseView, JsonObject } from '@xinu/proto';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import type { DaemonModule } from '../../src/host.ts';
import { HouseProgram } from '../../src/house/local/program.ts';
import { LOOK_MS } from '../../src/house/looks.ts';
import { houseModule } from '../../src/house/module.ts';
import { type DataDir, dataDir } from '../../src/store/datadir.ts';
import { finds, says } from '../kept/talk.ts';
import { openSet, setsIn } from '../support/backup-lab.ts';
import { until } from '../support/model-lab.ts';
import type { ScriptedDevice } from '../support/scripted-client.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { pairAtHost } from '../support/strangers.ts';
import { tempRoot } from '../support/temp-store.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { CAMERA, NAME, PORCH } from './support/camera.ts';
import { FABRIC, FakeDriver, FakeHost, type FakeLook, prt } from './support/fake-house.ts';
import { pair } from './support/with-daemon.ts';

// ST-312, through the whole daemon: the app, the gateway, the house, its program and a fake camera.

const CODE = 'the-code-of-the-camera';
/** Noise that is found again wherever it lies, as it is or in base64. */
const picture = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2_996)]);

const screen = (it: ScriptedDevice) =>
  it.frames('ping').findLast(({ frame }) => typeof frame['lookScreen'] === 'string')?.frame['lookScreen'];

async function lab(t: TestContext, turns: Turn[] = []) {
  const parts: { driver?: FakeDriver } = {};
  /** The house as it ships, on another host: its program runs in this process and has a fake camera. */
  const house = (dir: DataDir, m: DaemonModule): DaemonModule => {
    let own = m;
    return {
      ...m,
      wire(h) {
        const { clock } = h;
        const driver = (parts.driver = new FakeDriver(clock));
        driver.codes.set(CODE, () => {
          driver.has(CAMERA, PORCH);
          const added = driver.of(FABRIC);
          assert.ok(added !== undefined);
          return added;
        });
        const nothing = () => () => undefined;
        const signs = { open: nothing, ask: () => Promise.resolve(), hear: nothing };
        const program = { signs, drivers: [driver], clock };
        // Its log is the log of the daemon, in which the tests look for what must not be there.
        const host = new FakeHost(
          'home',
          clock,
          ({ stream }) => new HouseProgram({ stream, log: h.log, ...program }),
        );
        own = houseModule({ dir, host });
        own.wire(h);
      },
      work: (h, attempt) => own.work?.(h, attempt) ?? Promise.resolve(),
      stop: (ms) => own.stop?.(ms) ?? Promise.resolve(),
    };
  };
  const disk = join(dirname(tempRoot(t)), 'disk');
  mkdirSync(disk);
  const key = await deriveBundle(randomBytes(32));
  const d = await wholeDaemon(t, turns, {
    backup: { root: disk, key: JSON.stringify(key) },
    swap: (m, root) => (m.name === 'house' ? house(dataDir(root), m) : m),
  });
  await d.host.need('house');
  const { keeper } = d.host.port('house');
  d.store.tx((x) => d.host.port('house').confirm(x, 'home'));
  await keeper.settle();
  const { driver } = parts;
  assert.ok(driver !== undefined);

  const of = async () => {
    const { parts: all } = (await d.phone.call('GET', '/house')) as unknown as HouseView;
    const part = all.find((p) => p.id === prt(CAMERA));
    assert.ok(part !== undefined);
    return part;
  };
  const inFront = async (it: ScriptedDevice): Promise<void> => {
    if (it.ws === null) {
      await it.sync();
      await it.connect();
    }
    const before = screen(it);
    it.presence('active');
    const isActive = () =>
      d.host
        .port('presence')
        .active()
        .some((a) => a.deviceId === it.id);
    await until('the app is in front', () => isActive() && screen(it) !== before);
  };
  const tap = async (o: JsonObject = {}, by = d.phone): Promise<JsonObject> => ({
    ...{ requestId: randomUUID(), part: prt(CAMERA), partRev: (await of()).look?.rev ?? 0 },
    ...{ view: 'view_1', at: d.host.clock.now(), lookScreen: screen(by) ?? null, ...o },
  });
  const look = async (q: JsonObject, by = d.phone) =>
    (await by.call('POST', '/house/look', q)) as unknown as HouseLookAnswer;
  const frames = (by = d.phone): HouseFrame[] =>
    by.frames('house.frame').map((f) => f.frame['payload'] as unknown as HouseFrame);
  return {
    ...{ d, driver, disk, key, of, inFront, tap, look, frames },
    signs: (kind: 'house_camera' | 'house_camera_sound', on: boolean, more: JsonObject = {}, path = CAMERA) =>
      d.phone.change('POST', `/house/parts/${prt(path)}/camera`, {
        authority: d.phone.own({
          ...{ kind, part: prt(CAMERA), name: NAME, on, ...more },
        }) as unknown as JsonObject,
      }),
    /** A tap, and the camera that was asked because of it. */
    async opens(o: JsonObject = {}, by = d.phone): Promise<{ id: string; camera: FakeLook }> {
      const count = driver.looks.length;
      const { id } = await look(await tap(o, by), by);
      assert.ok(id !== undefined);
      await until('the camera is asked', () => driver.looks.length > count);
      const camera = driver.looks.at(-1);
      assert.ok(camera !== undefined);
      return { id, camera };
    },
    async ends(id: string, over: HouseFrame['over'], by = d.phone): Promise<void> {
      await until(`the look ends: ${over}`, () => frames(by).some((f) => f.look === id && 'over' in f));
      const own = frames(by).filter((f) => f.look === id);
      assert.equal(own.at(-1)?.over, over);
    },
  };
}

test('house.camera_look, house.camera_nowhere, ST-312: the owner looks at a camera, and nothing of the picture is anywhere but on their screen', async (t) => {
  const l = await lab(t);
  const { d, driver, frames } = l;
  await l.inFront(d.phone);
  assert.equal((await pair(d, CODE)).state, 'added');
  assert.deepEqual((await l.of()).look, { rev: 0, picture: false, sound: false });
  assert.deepEqual(await l.look(await l.tap()), { refused: 'conflict' }, 'it is off until it is switched on');

  // The signature is for this camera and this switch, and nothing else does it.
  const path = `/house/parts/${prt(CAMERA)}/camera`;
  await assert.rejects(d.phone.change('POST', path), /needs_approval/);
  const other = { authority: d.phone.own({ kind: 'resume' }) as unknown as JsonObject };
  await assert.rejects(d.phone.change('POST', path, other), /approval_mismatch/);
  await assert.rejects(l.signs('house_camera', true, {}, 9), /approval_mismatch/);
  await assert.rejects(l.signs('house_camera', true, { name: 'Garden' }), /conflict/);
  await assert.rejects(l.signs('house_camera', true, { sound: true }), /approval_mismatch|invalid/);
  await assert.rejects(l.signs('house_camera_sound', true), /conflict/);
  assert.deepEqual((await l.of()).look, { rev: 0, picture: false, sound: false });
  await l.signs('house_camera', true);
  await l.signs('house_camera_sound', true);
  assert.deepEqual((await l.of()).look, { rev: 2, picture: true, sound: true });

  const mac = await pairAtHost(d);
  await l.inFront(mac);
  const { id, camera } = await l.opens();
  const [one, two, voices] = [picture(), picture(), randomBytes(3_000)];
  camera.tell({ jpeg: one });
  await until('the picture is there', () => frames().length === 1);
  camera.tell({ sound: voices });
  await until('the sound is there', () => frames().length === 2);
  await d.waited(100);
  await d.phone.call('POST', `/house/look/${id}/open`);
  camera.tell({ jpeg: two });
  await until('the next one is there', () => frames().length === 3);
  assert.deepEqual(
    frames().map((f) => [f.look, f.n, f.picture ?? f.sound]),
    [one, voices, two].map((b, i) => [id, i + 1, b.toString('base64')]),
  );
  await d.phone.call('DELETE', `/house/look/${id}`);
  await l.ends(id, 'closed');
  await until('the camera is let go', () => camera.signal.aborted);
  assert.deepEqual(frames(mac), [], 'no other device of the owner has seen it');
  assert.equal(driver.looks.length, 1);

  await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint: l.key.fingerprint });
  await d.host.port('backupService').idle();
  const [set] = setsIn(l.disk);
  assert.ok(set !== undefined);
  const kept = await openSet(t, l.disk, l.key, set);
  await d.stop();
  const files = readdirSync(d.root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  const all = files.map((f) => readFileSync(join(f.parentPath, f.name)));
  assert.ok(
    all.some((b) => b.includes(NAME)),
    'the camera itself is known',
  );
  const places = [
    ...all,
    ...[kept.bytes, d.lines.join(''), JSON.stringify(d.server.calls())].map((x) => Buffer.from(x, 'latin1')),
  ];
  for (const b of [one, two, voices])
    for (const mark of [
      b.subarray(900, 930),
      b.toString('base64').slice(1_200, 1_240),
      b.toString('hex', 900, 930),
    ])
      assert.equal(places.filter((p) => p.includes(mark)).length, 0);
  // Nor that there was a look.
  assert.equal(places.filter((p) => p.includes(id)).length, 0);
});

test('house.camera_ends, house.camera_lost_close, house.camera_revoked, ST-312: a look ends with everything that ends it', async (t) => {
  const l = await lab(t);
  const { d, driver, frames } = l;
  await l.inFront(d.phone);
  assert.equal((await pair(d, CODE)).state, 'added');
  await l.signs('house_camera', true);
  const says = (id: string, by = d.phone) => by.call('POST', `/house/look/${id}/open`);
  /** Nothing of it comes any more, whatever the camera does. */
  const isOver = async ({ id, camera }: { id: string; camera: FakeLook }, by = d.phone): Promise<void> => {
    const { length } = frames(by);
    camera.tell({ jpeg: picture() });
    await d.waited(1_000);
    await assert.rejects(says(id, by), /not_found/);
    assert.equal(frames(by).length, length);
    assert.equal(camera.signal.aborted, true);
  };

  // The message that closes it never comes.
  const lost = await l.opens();
  await d.waited(5_000);
  await l.ends(lost.id, 'unseen');
  await isOver(lost);

  // The same request again, a tap of long ago, and one of another device on this look.
  const q = await l.tap();
  assert.equal((await l.look(q)).id, q['requestId']);
  assert.deepEqual(await l.look(q), { refused: 'replayed' });
  assert.deepEqual(await l.look(await l.tap({ at: d.host.clock.now() - 11_000 })), { refused: 'stale' });
  const mac = await pairAtHost(d);
  const tapped = await l.tap();
  await assert.rejects(l.look(tapped, mac), /house_refused/, 'an app that is not in front');
  await l.inFront(mac);
  await assert.rejects(says((q as { requestId: string }).requestId, mac), /not_found/);

  // Its time, though the view is open all along.
  const long = await l.opens();
  // Some seconds are left for what the machine of the test itself needs.
  for (let at = 0; at < LOOK_MS - 20_000; at += 2_000) {
    long.camera.tell({ jpeg: picture() });
    await says(long.id);
    await d.waited(2_000);
  }
  assert.equal(
    frames().some((f) => f.look === long.id && f.over !== undefined),
    false,
  );
  await d.waited(20_000);
  await l.ends(long.id, 'time');
  await isOver(long);

  // The screen is locked.
  const locked = await l.opens();
  d.phone.presence('idle');
  await until('the phone is locked', () =>
    d.host
      .port('presence')
      .active()
      .every((a) => a.deviceId !== d.phone.id),
  );
  await d.waited(1_000);
  await l.ends(locked.id, 'device');
  await isOver(locked);
  await l.inFront(d.phone);

  // The camera is switched off, and its old tile opens nothing.
  const old = await l.tap();
  const off = await l.opens();
  await l.signs('house_camera', false);
  await l.ends(off.id, 'changed');
  await isOver(off);
  assert.deepEqual(await l.look({ ...old, at: d.host.clock.now() }), { refused: 'conflict' });
  await l.signs('house_camera', true);

  // The device that looks is removed.
  const { length } = driver.looks;
  const removed = await l.opens({}, mac);
  assert.equal(driver.looks.length, length + 1);
  await d.phone.change('POST', `/devices/${mac.id}/revoke`);
  const before = frames(mac).filter((f) => f.picture !== undefined).length;
  removed.camera.tell({ jpeg: picture() });
  await d.waited(1_000);
  await until('the camera is let go', () => removed.camera.signal.aborted);
  assert.equal(frames(mac).filter((f) => f.picture !== undefined).length, before);
});

/** Two signed streams of one phone. ScriptedDevice collects frames from both. */
async function watching(t: TestContext) {
  const l = await lab(t);
  const { phone } = l.d;
  await l.inFront(phone);
  assert.equal((await pair(l.d, CODE)).state, 'added');
  await l.signs('house_camera', true);
  await l.signs('house_camera_sound', true);
  const first = phone.ws;
  assert.ok(first);
  t.after(() => first.terminate());
  const { id, camera } = await l.opens();
  const again = async () => {
    const before = screen(phone);
    await phone.connect();
    phone.presence('active');
    await until('the new stream has said it is active', () => screen(phone) !== before);
  };
  const fresh = async () => {
    await assert.rejects(phone.call('POST', `/house/look/${id}/open`), /not_found/);
    await until('the camera was released', () => camera.signal.aborted);
    assert.deepEqual(await l.look(await l.tap({ requestId: id })), { refused: 'replayed' });
    const next = await l.opens();
    assert.notEqual(next.id, id);
    next.camera.tell({ jpeg: picture() });
    await until('the new tap shows a picture', () => l.frames().some((f) => f.look === next.id));
    const media = l.frames().filter((f) => f.picture !== undefined || f.sound !== undefined);
    assert.deepEqual(
      media.map((f) => f.look),
      [next.id],
    );
  };
  return { ...l, first, phone, id, camera, again, fresh };
}

test('house.camera_stream: another socket of the same device receives neither picture nor sound', async (t) => {
  const { phone, frames, camera, first, id, look, tap } = await watching(t);
  const before = phone.frames('ping').length;
  await phone.connect();
  const second = phone.ws;
  assert.ok(second);
  const received: JsonObject[] = [];
  second.on('message', (data) => {
    const frame = JSON.parse((data as Buffer).toString()) as JsonObject;
    if (frame['type'] === 'house.frame') received.push(frame);
  });
  await until('both streams are live', () => phone.frames('ping').length > before);
  camera.tell({ jpeg: picture() });
  await until('the picture arrived', () => frames().some((f) => f.picture !== undefined));
  camera.tell({ sound: randomBytes(300) });
  await until('the sound arrived', () => frames().some((f) => f.sound !== undefined));
  // Wait for everything already sent on the second socket.
  const pong = once(second, 'pong');
  second.ping();
  await pong;
  assert.deepEqual(
    frames().map((f) => f.n),
    [1, 2],
  );
  const closed = once(first, 'close');
  first.close();
  await closed;
  await until('closing the first releases the camera', () => camera.signal.aborted);
  await assert.rejects(phone.call('POST', `/house/look/${id}/open`), /not_found/);
  await assert.rejects(look(await tap()), /house_refused/, 'the other socket never said active');
  assert.deepEqual(received, []);
  assert.equal(frames().length, 2, 'no end frame goes to the other socket');
});

test('house.camera_stream: another foreground stream ends the look even while the first stays open', async (t) => {
  const l = await watching(t);
  await l.again();
  await l.fresh();
  await l.ends(l.id, 'device');
});

test('house.camera_stream: immediate reconnect cannot continue a look before the next clock check', async (t) => {
  const { phone, again, fresh } = await watching(t);
  phone.drop();
  await again();
  await fresh();
});

test('house.camera_tap: a delayed first delivery cannot open on a reconnected phone', async (t) => {
  const l = await watching(t);
  const delayed = await l.tap();
  l.phone.drop();
  await l.again();
  assert.deepEqual(await l.look(delayed), { refused: 'stale' });
  assert.deepEqual(await l.look(delayed), { refused: 'replayed' });
  const legacy = await l.tap();
  delete legacy['lookScreen'];
  assert.deepEqual(await l.look(legacy), { refused: 'stale' });
  await l.fresh();
  assert.equal(l.driver.looks.length, 2, 'only the two explicit taps asked the camera');
});

test('house.camera_tap: returning to the foreground on the same socket requires a new tap', async (t) => {
  const l = await watching(t);
  const delayed = await l.tap();
  l.phone.presence('idle');
  await l.ends(l.id, 'device');
  await l.inFront(l.phone);
  const current = await l.opens();
  assert.deepEqual(await l.look(delayed), { refused: 'stale' });
  await l.phone.call('POST', `/house/look/${current.id}/open`);
  assert.equal(l.driver.looks.length, 2);
});

test('house.camera_no_bot, ST-312: a bot gets no picture on its own, and neither does an act of the app', async (t) => {
  const part = prt(CAMERA);
  const l = await lab(t, [
    finds('house', 'look', { part }),
    // The owner asked for news. The reader of that order answers before the bot tries again.
    says(JSON.stringify({ ordered: 'no', time: 'now', is_set: false, message: '', receivers: [] })),
    finds('house', 'act', { parts: [part], ability: 'camera', value: 'present' }),
    finds('house', 'read', { part }),
    says('I cannot show it.'),
  ]);
  const { d, driver } = l;
  await l.inFront(d.phone);
  assert.equal((await pair(d, CODE)).state, 'added');
  await l.signs('house_camera', true);
  assert.equal(await d.ask(await d.thread(), 'Tell me the news.'), 'succeeded');
  const calls = d.server.calls();
  assert.match(JSON.stringify(calls[2]), /The owner has not spoken of this camera/);
  assert.equal(calls.length, 5, 'the order was read and the bot tried all three');
  for (const value of ['present', 'on'])
    await assert.rejects(
      d.phone.change('POST', '/house/act', { part, ability: 'camera', value }),
      /invalid_argument|house_/,
    );
  assert.deepEqual(driver.looks, []);
  assert.deepEqual(d.phone.frames('house.frame'), []);
});
