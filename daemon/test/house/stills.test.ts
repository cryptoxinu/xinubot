import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { HouseFrame } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import { Looks } from '../../src/house/looks.ts';
import { codeIs } from '../support/temp-store.ts';
import { CAMERA, PHONE, cameraLab } from './support/camera.ts';
import { prt } from './support/fake-house.ts';

// The owner's look at a camera that a maker's account reaches (R-726): one still after the other. The way through the whole
// daemon is in `hass-camera-daemon.test.ts`.

const silent = (): Promise<Uint8Array> => Promise.reject(new XinuError('house_no_answer', 'no picture'));

async function lab(t: TestContext) {
  const l = await cameraLab(t);
  l.signs('house_camera', true);
  l.store.tx((x) =>
    x
      .prepare('UPDATE house_devices SET account_id = ?, ref = ?')
      .run([`acc_${'0'.repeat(26)}`, 'camera.yard']),
  );
  const shown: HouseFrame[] = [];
  const life = new AbortController();
  const maker = {
    asked: [] as string[],
    isHome: true,
    gives: (() => Promise.resolve(Buffer.from('still'))) as (signal: AbortSignal) => Promise<Uint8Array>,
  };
  const looks = new Looks({
    ...{ clock: l.clock, log: () => l.log, store: () => l.store, keeper: () => l.house.keeper },
    screen: () => ({ id: 'screen', signal: life.signal, show: (f) => void shown.push(f) }),
    stills: {
      needsReach() {
        if (!maker.isHome) throw new XinuError('house_not_home', 'the server is not at home');
      },
      still(via, _, signal) {
        maker.asked.push(via.ref);
        return maker.gives(signal);
      },
    },
  });
  let n = 0;
  return {
    ...{ ...l, looks, maker, life, shown },
    opens(): string {
      const { id } = l.store.tx((x) =>
        looks.start(x, { ...l.tap(), requestId: `still-number-${(n += 1)}`, lookScreen: 'screen' }, PHONE),
      );
      return id ?? assert.fail('the look was refused');
    },
    overs: () => shown.flatMap((f) => f.over ?? []),
  };
}

test('house.camera_stills: one still follows the other until the look ends, and the program of the house hears nothing of it', async (t) => {
  const l = await lab(t);
  assert.deepEqual(l.part(CAMERA)?.look, { rev: 1, picture: true, sound: false, silent: true });
  assert.throws(() => l.signs('house_camera_sound', true), codeIs('house_refused'), 'it has no sound');
  const id = l.opens();
  await l.clock.advance(100);
  assert.deepEqual(
    l.shown.map((f) => [f.look, f.n, Buffer.from(f.picture ?? '', 'base64').toString()]),
    [[id, 1, 'still']],
  );
  await l.clock.advance(1_400);
  assert.equal(l.shown.length, 3);
  l.looks.close(id, PHONE);
  await l.clock.advance(5_000);
  assert.deepEqual([l.overs(), l.shown.length, l.maker.asked.length], [['closed'], 4, 3]);
  assert.deepEqual([...new Set(l.maker.asked)], ['camera.yard']);
  assert.equal(l.driver.looks.length, 0);
});

test('house.camera_stills: a still that is on its way as the look ends is let go and shown to nobody', async (t) => {
  const l = await lab(t);
  const asked: AbortSignal[] = [];
  let hands: (b: Uint8Array) => void = () => undefined;
  l.maker.gives = (signal) => {
    asked.push(signal);
    return new Promise((resolve) => (hands = resolve));
  };
  l.opens();
  await l.clock.advance(100);
  l.signs('house_camera', false);
  l.looks.again();
  assert.deepEqual([l.overs(), asked.map((s) => s.aborted)], [['changed'], [true]]);
  hands(Buffer.from('late'));
  await l.clock.advance(2_000);
  assert.deepEqual([l.shown.length, asked.length], [1, 1]);
});

test('house.camera_stills: a camera that is silent for ten seconds has stopped, and one whose account is refused at once', async (t) => {
  const l = await lab(t);
  const id = l.opens();
  await l.clock.advance(100);
  l.maker.gives = silent;
  for (let s = 0; s < 4; s += 1) {
    await l.clock.advance(2_000);
    l.looks.open(id, PHONE);
  }
  assert.deepEqual(l.overs(), [], 'a short gap ends nothing');
  await l.clock.advance(2_900);
  assert.deepEqual(l.overs(), ['camera']);
  const { length } = l.maker.asked;
  await l.clock.advance(2_000);
  assert.equal(l.maker.asked.length, length);

  l.maker.gives = () => Promise.reject(new XinuError('needs_sign_in', 'the token is refused'));
  l.opens();
  await l.clock.advance(100);
  assert.deepEqual(l.overs(), ['camera', 'camera']);
});

test('house.camera_stills: away from home, and for a tap on another version of the camera, nothing is asked', async (t) => {
  const l = await lab(t);
  l.maker.isHome = false;
  assert.throws(() => l.opens(), codeIs('house_not_home'));
  l.maker.isHome = true;
  const old = { ...l.tap(), requestId: 'an-old-tap-0001', lookScreen: 'screen', part: prt(CAMERA) };
  l.signs('house_camera', false);
  l.signs('house_camera', true);
  assert.deepEqual(
    l.store.tx((x) => l.looks.start(x, old, PHONE)),
    { refused: 'conflict' },
  );
  assert.deepEqual([l.maker.asked, l.shown], [[], []]);
});
