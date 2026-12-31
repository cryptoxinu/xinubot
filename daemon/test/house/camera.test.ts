import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { type TestContext, test } from 'node:test';
import { fromHouse } from '@xinu/proto/house';
import type { HouseEvent } from '@xinu/proto/house';
import { HouseClient } from '../../src/house/links.ts';
import { MOST_PICTURE, STILL_MS } from '../../src/house/local/looks.ts';
import { HouseProgram } from '../../src/house/local/program.ts';
import { LOOK_MS } from '../../src/house/looks.ts';
import { FakeClock } from '../support/fake-clock.ts';
import { codeIs } from '../support/temp-store.ts';
import { chatHouse } from './support/chat.ts';
import { CAMERA, MAC, NAME, PHONE, PORCH, cameraLab, jpeg } from './support/camera.ts';
import { FakeDriver, dev, prt } from './support/fake-house.ts';
import { lines } from './support/program.ts';

// The owner's look at a camera (R-639). The way through the whole daemon is in `camera-daemon.test.ts`.

test('house.camera_look: a camera is off until it is switched on, and then a tap shows it to that device alone', async (t) => {
  const l = await cameraLab(t);
  assert.deepEqual(l.part(CAMERA)?.look, { rev: 0, picture: false, sound: false });
  assert.deepEqual(l.looks(), { refused: 'conflict' });
  l.signs('house_camera', true);
  assert.deepEqual(l.part(CAMERA)?.look, { rev: 1, picture: true, sound: false });

  l.front.add(MAC);
  const at = l.clock.now();
  const q = l.tap();
  const answer = l.store.tx((x) => l.house.looks.start(x, q, PHONE));
  assert.deepEqual(answer, { id: q.requestId, until: at + LOOK_MS });
  await l.clock.advance(100);
  assert.deepEqual(
    l.driver.looks.map((x) => [x.part, x.sound]),
    [[prt(CAMERA), false]],
  );
  await l.shows('one');
  await l.shows('two');
  assert.deepEqual(l.saw(), ['one', 'two']);
  assert.deepEqual(
    l.shown.map((s) => [s.frame.look, s.frame.n]),
    [
      [q.requestId, 1],
      [q.requestId, 2],
    ],
  );
  assert.deepEqual(l.saw(MAC), []);
  l.house.looks.close(q.requestId, PHONE);
  await l.shows('three');
  assert.deepEqual(l.saw(), ['one', 'two', 'over: closed']);
  assert.equal(l.camera().signal.aborted, true, 'the camera is let go');
});

test('house.camera_look: only an app that is in front looks, and only while the server is at home', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  assert.throws(() => l.looks({}, MAC), codeIs('house_refused'));
  l.host.moves('elsewhere');
  await l.clock.advance(1_000);
  assert.throws(() => l.looks(), codeIs('house_not_home'));
  assert.equal(l.driver.looks.length, 0);
});

test('house.camera_look: a second look in a view ends the first, and two views each have their own', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  const first = l.camera();
  await l.opens();
  assert.equal(first.signal.aborted, true);
  assert.deepEqual(l.saw(), ['over: closed']);
  const second = l.camera();
  await l.opens({ view: 'view_2' });
  assert.equal(second.signal.aborted, false);
});

test('house.camera_ends: at its end time, 5 minutes at most, however long the view is open', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  const id = await l.opens();
  for (let at = 100; at + 2_000 < LOOK_MS; at += 2_000) {
    l.camera().tell({ jpeg: jpeg('now') });
    l.house.looks.open(id, PHONE);
    await l.clock.advance(2_000);
  }
  assert.ok(l.saw().every((s) => s === 'now'));
  const before = l.saw().length;
  await l.clock.advance(2_000);
  assert.deepEqual(l.saw().slice(before), ['over: time']);
  await l.shows('late');
  assert.equal(l.saw().length, before + 1);
  assert.throws(() => l.house.looks.open(id, PHONE), codeIs('not_found'));
  assert.equal(l.camera().signal.aborted, true);
});

test('house.camera_ends: with the lock of the screen, the app in the background and a lost connection', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  l.front.delete(PHONE);
  l.camera().tell({ jpeg: jpeg('behind the lock') });
  await l.clock.advance(1);
  assert.deepEqual(l.saw(), ['over: device']);
  // Also when no picture comes that would ask.
  l.front.add(PHONE);
  await l.opens();
  l.front.delete(PHONE);
  await l.clock.advance(1_000);
  assert.deepEqual(l.saw(), ['over: device', 'over: device']);
  assert.ok(l.driver.looks.every((x) => x.signal.aborted));
});

test('house.camera_ends: a second device can neither keep a look open nor close it', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  l.front.add(MAC);
  const id = await l.opens();
  assert.throws(() => l.house.looks.open(id, MAC), codeIs('not_found'));
  assert.throws(() => l.house.looks.close(id, MAC), codeIs('not_found'));
  await l.shows('one');
  assert.deepEqual([l.saw(), l.saw(MAC)], [['one'], []]);
});

test('house.camera_ends: a request is good for one use and for 10 seconds, also over a restart', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.clock.advance(20_000);
  const q = l.tap();
  const asks = (looks = l.house.looks) => l.store.tx((x) => looks.start(x, q, PHONE));
  assert.equal(asks().id, q.requestId);
  assert.deepEqual(asks(), { refused: 'replayed' });
  l.house.looks.close(q.requestId, PHONE);
  assert.deepEqual(asks(), { refused: 'replayed' });
  // The daemon that begins now knows of no request, so it takes none from before.
  await l.clock.advance(1_000);
  const { looks } = l.make();
  assert.deepEqual(asks(looks), { refused: 'stale' });

  assert.deepEqual(l.looks({ at: l.clock.now() - 10_001 }), { refused: 'stale' });
  assert.deepEqual(l.looks({ at: l.clock.now() + 2_001 }), { refused: 'stale' }, 'kept for later');
  assert.ok('id' in l.looks({ at: l.clock.now() - 9_000 }));
});

test('house.camera_ends: a camera that fails, stops, or shows the same for long is not shown as if it were now', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  l.camera().ends(new Error('CANARY of the camera'));
  await l.clock.advance(100);
  assert.deepEqual(l.saw(), ['over: camera']);
  await l.opens();
  l.camera().ends();
  await l.clock.advance(100);
  assert.deepEqual(l.saw(), ['over: camera', 'over: camera']);
  const id = await l.opens();
  await l.shows('one');
  for (let at = 0; at < STILL_MS; at += 2_000) {
    l.house.looks.open(id, PHONE);
    await l.clock.advance(2_000);
  }
  assert.deepEqual(l.saw().slice(2), ['one', 'over: camera']);
  assert.doesNotMatch(l.log.said.join('\n'), /CANARY/);
});

test('house.camera_lost_close: the message that closes the view never comes, and after 5 seconds nothing more is sent', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  const id = l.looks().id ?? '';
  await l.clock.advance(3_000);
  l.house.looks.open(id, PHONE);
  await l.clock.advance(4_800);
  await l.shows('still open');
  await l.clock.advance(100);
  l.camera().tell({ jpeg: jpeg('too late') });
  await l.clock.advance(10_000);
  assert.deepEqual(l.saw(), ['still open', 'over: unseen']);
  assert.equal(l.camera().signal.aborted, true);
  // The app that comes back does not go on with it.
  assert.throws(() => l.house.looks.open(id, PHONE), codeIs('not_found'));
});

/** The program of the house, and nobody but this test that asks it. */
async function alone(t: TestContext) {
  const clock = new FakeClock();
  const [mine, theirs] = duplexPair();
  const driver = new FakeDriver(clock).has(CAMERA, PORCH);
  const signs = { open: () => () => undefined, ask: () => Promise.resolve(), hear: () => () => undefined };
  const log = lines();
  const program = new HouseProgram({ stream: theirs, signs, drivers: [driver], clock, log });
  t.after(() => program.stop());
  const events: HouseEvent[] = [];
  const client = new HouseClient({
    ...{ channel: { stream: mine, onEnd: () => undefined }, clock, log, onEnd: () => undefined },
    onEvent: (e) => void (e.event !== 'ready' && events.push(e)),
  });
  await program.start();
  const ask = (look: string, o: { until?: number; sound?: boolean; again?: true } = {}) =>
    client.ask('look', { look, part: prt(CAMERA), until: clock.now() + LOOK_MS, sound: false, ...o }, 1_000);
  const said = () => events.map((e) => (e.event === 'look_end' ? `${e.look} ${e.why}` : e.event));
  return { clock, driver, ask, said };
}

test('house.camera_lost_close: the program of the house ends a look by its own clock when the daemon hangs', async (t) => {
  const { clock, driver, ask, said } = await alone(t);
  await ask('one');
  await clock.advance(4_000);
  await ask('one', { again: true });
  await clock.advance(4_999);
  assert.deepEqual(said(), []);
  await clock.advance(1);
  assert.deepEqual(said(), ['one unseen']);
  driver.looks[0]?.tell({ jpeg: jpeg('late') });
  await clock.advance(100);
  assert.deepEqual(said(), ['one unseen']);
  // A word that was under way renews nothing that has ended.
  await assert.rejects(ask('one', { again: true }), codeIs('not_found'));
  assert.equal(driver.looks.length, 1);

  // An end time that is further away than any may be counts as 5 minutes.
  await ask('two', { until: clock.now() + 10 * LOOK_MS });
  for (let at = 0; at < LOOK_MS; at += 2_000) {
    driver.looks[1]?.tell({ jpeg: jpeg('now') });
    if (at > 0) await ask('two', { again: true });
    await clock.advance(2_000);
  }
  assert.equal(said().at(-1), 'two time');
  assert.equal(driver.looks[1]?.signal.aborted, true);
});

test('house.camera_stale_tile: a tile that was drawn before the camera was changed, moved or switched opens nothing', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  const changes: Record<string, () => unknown> = {
    'another name': () => l.store.tx((x) => l.house.edits.patchPart(x, prt(CAMERA), { name: 'Garden' })),
    'another room': () => l.store.tx((x) => l.house.edits.patchPart(x, prt(CAMERA), { newRoom: 'Yard' })),
    'back out of it': () => l.store.tx((x) => l.house.edits.patchPart(x, prt(CAMERA), { room: null })),
    'off and on again': () => {
      l.signs('house_camera', false, 'Garden');
      l.signs('house_camera', true, 'Garden');
    },
    'sound switched on': () => l.signs('house_camera_sound', true, 'Garden'),
    'another device in its place': async () => {
      const part = l.driver.parts.get(prt(CAMERA));
      if (part !== undefined) part.model = 'Another model';
      await l.house.keeper.again();
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const old = l.rev();
    const running = await l.opens();
    const before = l.saw().length;
    await change();
    assert.ok(l.rev() > old, what);
    assert.deepEqual(l.looks({ partRev: old }), { refused: 'conflict' }, what);
    // And what was open is over with it.
    await l.clock.advance(1_000);
    assert.deepEqual(l.saw().slice(before), ['over: changed'], what);
    assert.throws(() => l.house.looks.open(running, PHONE), codeIs('not_found'));
  }
  assert.deepEqual(l.looks({ part: prt(9), partRev: 1 }), { refused: 'conflict' });
});

test('house.camera_revoked: a look ends at once when the camera is switched off, and when it leaves the house', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  l.signs('house_camera', false);
  assert.deepEqual(l.saw(), ['over: changed']);
  await l.clock.advance(1);
  assert.equal(l.camera().signal.aborted, true);
  l.signs('house_camera', true);
  await l.opens();
  l.store.tx((x) => l.house.forget(x, dev(CAMERA)));
  l.camera().tell({ jpeg: jpeg('of a camera that is gone') });
  await l.clock.advance(1_000);
  assert.deepEqual(l.saw().slice(1), ['over: changed']);
  const rows = l.store.readTx((r) => r.prepare('SELECT * FROM house_cameras').all([]));
  assert.deepEqual(rows, [], 'its switch goes with it');
});

test('house.camera_revoked: a look ends when the server leaves home, and when the program of the house ends', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  l.host.dies();
  await l.clock.advance(5_000);
  assert.deepEqual(l.saw(), ['over: away']);
  await l.opens();
  l.host.moves('elsewhere');
  l.host.moves('home');
  await l.clock.advance(1_000);
  assert.deepEqual(l.saw(), ['over: away', 'over: away'], 'the same network a second time is another stay');
});

test('house.camera_silent: without its own signature no sound leaves the side of the camera, also when it sends some', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  const said = (): void => l.camera().tell({ sound: Buffer.from('voices') });
  assert.equal(l.camera().sound, false, 'it is not asked for any');
  said();
  await l.shows('one');
  assert.deepEqual(l.saw(), ['one']);

  l.signs('house_camera_sound', true);
  assert.deepEqual(l.saw(), ['one', 'over: changed'], 'a look that goes on gets no sound');
  await l.opens();
  assert.equal(l.camera().sound, true);
  said();
  await l.shows('two');
  assert.deepEqual(l.saw().slice(2), ['sound voices', 'two']);
  // Taken back alone: the picture stays on.
  l.signs('house_camera_sound', false);
  await l.opens();
  said();
  await l.shows('three');
  assert.deepEqual(l.saw().slice(4), ['over: changed', 'three']);
});

test('house.camera_silent: the program of the house itself hands on no sound that nobody asked for', async (t) => {
  const { clock, driver, ask, said } = await alone(t);
  for (const [n, sound] of [false, true].entries()) {
    await ask(`look ${n}`, { sound });
    driver.looks[n]?.tell({ sound: Buffer.from('voices') });
    await clock.advance(100);
    assert.deepEqual(said(), sound ? ['frame'] : []);
  }
});

test('house.camera_sound_alone: no word on the picture switches the sound on, and it goes off with the picture', async (t) => {
  const l = await cameraLab(t);
  const is = () => [l.part(CAMERA)?.look?.picture, l.part(CAMERA)?.look?.sound];
  assert.throws(() => l.signs('house_camera_sound', true), codeIs('conflict'));
  assert.deepEqual(is(), [false, false]);
  l.signs('house_camera', true);
  assert.deepEqual(is(), [true, false]);
  l.signs('house_camera_sound', true);
  l.signs('house_camera', false);
  l.signs('house_camera', true);
  assert.deepEqual(is(), [true, false], 'the sheet for the picture brings no sound back');
  assert.throws(() => l.signs('house_camera_sound', true, 'Garden'), codeIs('conflict'), 'another name');
  assert.deepEqual(is(), [true, false]);
});

test('house.camera_nowhere: what is no picture or too large goes no further, and a line that breaks off is quoted in no log', async (t) => {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  await l.opens();
  l.camera().tell({ jpeg: Buffer.from('<html>CANARY</html>') });
  l.camera().tell({ jpeg: jpeg('CANARY'.padEnd(MOST_PICTURE, 'x')) });
  await l.shows('one');
  assert.deepEqual(l.saw(), ['one']);

  const [mine, theirs] = duplexPair();
  const log = lines();
  const client = new HouseClient({
    ...{ channel: { stream: mine, onEnd: () => undefined }, clock: l.clock, log },
    ...{ onEvent: () => assert.fail('it is no event'), onEnd: () => undefined },
  });
  t.after(() => client.end());
  theirs.write('CANARY{"event":"frame"\n{"event":"frame","look":"x","picture":"CANARY');
  theirs.end();
  await l.clock.advance(100);
  assert.equal(log.said.length, 2);
  assert.doesNotMatch(log.said.join('\n'), /CANARY/);
  assert.throws(() => fromHouse('CANARY'), { message: 'a line is no JSON' });
});

test('house.camera_no_bot: a bot sees that the camera is there, and nothing that it can say opens one that is off', async (t) => {
  const h = await chatHouse(t, (d) => d.has(CAMERA, PORCH));
  h.store.tx((x) => x.prepare("UPDATE house_parts SET name_by = 'owner'").run([]));
  // One still is all there is for a bot (R-726), and only of a camera that the owner has switched on.
  assert.deepEqual(
    Object.keys(h.tool.operations).filter((op) => /look|camera|picture/.test(op)),
    ['look'],
  );
  const said = 'show me the porch camera';
  await assert.rejects(h.calls('look', { part: prt(CAMERA) }, { said }), /is off, and nobody has looked/);
  const { json } = await h.calls('read', { part: prt(CAMERA) }, { said });
  assert.doesNotMatch(JSON.stringify(json), /"look"|"rev"/);
  for (const value of ['on', 'present', 'look'])
    for (const ability of ['camera', 'power'] as const)
      await assert.rejects(h.calls('act', { parts: [prt(CAMERA)], ability, value }, { said }));
  // Nor do the owner's own words in a chat.
  for (const words of [said, 'turn on the porch camera', `open ${NAME}`]) h.says(words);
  await h.clock.advance(1_000);
  assert.deepEqual([h.driver.looks, h.driver.asked.filter((a) => a.startsWith('act'))], [[], []]);
});
