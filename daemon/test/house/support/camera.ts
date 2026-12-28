import type { TestContext } from 'node:test';
import type { HouseFrame, HouseLookRequest, OwnerHouseCamera } from '@xinu/proto';
import { switchCamera } from '../../../src/house/cameras.ts';
import { type FakeDriver, type FakeLook, type FakePart, fakeHouse, prt } from './fake-house.ts';

export const CAMERA = 1;
export const NAME = 'Porch camera';
export const PORCH: FakePart = {
  ...{ name: NAME, kind: 'camera', told: { camera: 'present', sensor: { motion: false } } },
};
export const [PHONE, MAC] = ['dev_phone', 'dev_mac'];
/** The start of a JPEG, and words that a test looks for. */
export const jpeg = (words: string): Uint8Array =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(words)]);
/** What a frame shows, or `over` with its reason. */
export const seen = ({ picture, sound, over }: HouseFrame): string =>
  picture !== undefined
    ? Buffer.from(picture, 'base64').subarray(4).toString()
    : sound !== undefined
      ? `sound ${Buffer.from(sound, 'base64').toString()}`
      : `over: ${over}`;

/** A house with a camera, the owner's phone in front of them, and what each device was shown. */
export async function cameraLab(t: TestContext, has: (d: FakeDriver) => void = (d) => d.has(CAMERA, PORCH)) {
  const shown: { device: string; frame: HouseFrame }[] = [];
  let next = 0;
  const screen = () => ({ id: `screen-${++next}`, life: new AbortController() });
  const screens = new Map([[PHONE, screen()]]);
  const front = {
    add: (device: string) => screens.set(device, screen()),
    delete(device: string) {
      screens.get(device)?.life.abort();
      screens.delete(device);
    },
  };
  const h = await fakeHouse(t, {
    ...{ has, named: true },
    screen(device) {
      const current = screens.get(device);
      if (current === undefined) return undefined;
      return {
        id: current.id,
        signal: current.life.signal,
        show: (frame) => void shown.push({ device, frame }),
      };
    },
  });
  let requests = 0;
  const rev = (): number => h.part(CAMERA)?.look?.rev ?? -1;
  const tap = (o: Partial<HouseLookRequest> = {}, device = PHONE): HouseLookRequest => ({
    ...{ requestId: `request-number-${++requests}`, part: prt(CAMERA), partRev: rev(), view: 'view_1' },
    ...{ at: h.clock.now(), lookScreen: screens.get(device)?.id ?? '', ...o },
  });
  const signs = (kind: OwnerHouseCamera['kind'] | 'house_camera_sound', on: boolean, name = NAME): void => {
    const body = { v: 1, expiresAt: 0, epoch: 1, deviceId: PHONE, nonce: 'n' } as const;
    h.store.tx((x) => switchCamera(x, { ...body, kind, part: prt(CAMERA), name, on }, PHONE, h.clock.now()));
    h.house.looks.again();
  };
  const looks = (o: Partial<HouseLookRequest> = {}, device = PHONE) =>
    h.store.tx((x) => h.house.looks.start(x, tap(o, device), device));
  const camera = (): FakeLook => {
    const last = h.driver.looks.at(-1);
    if (last === undefined) throw new Error('nobody has asked the camera');
    return last;
  };
  return {
    ...{ ...h, shown, front, rev, tap, signs, looks, camera },
    /** The owner looks, and the camera has been asked. */
    async opens(o: Partial<HouseLookRequest> = {}, device = PHONE): Promise<string> {
      const { id } = looks(o, device);
      if (id === undefined) throw new Error('the look was refused');
      await h.clock.advance(100);
      return id;
    },
    /** The camera sends a picture. */
    async shows(words: string, at = camera()): Promise<void> {
      at.tell({ jpeg: jpeg(words) });
      await h.clock.advance(100);
    },
    saw: (device = PHONE) => shown.filter((s) => s.device === device).map((s) => seen(s.frame)),
  };
}
