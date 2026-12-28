import type { PlaceAnswer } from '@xinu/proto';
import type { Host, PortMap } from '../host.ts';
import { DeviceAsks } from './device-asks.ts';
import type { Devices } from './devices.ts';
import { isHeld } from './held.ts';
import type { PresenceBook } from './presence.ts';
import { Visibility } from './private.ts';

/** The first time the phone asks the owner whether it may say it. Later it takes a second or two. */
export const WAIT_MS = 20_000;

type OwnerPlace = PortMap['ownerPlace'];
type Point = NonNullable<PlaceAnswer['place']>;

/**
 * Where the owner's phone is, for one question. Only the phone that is in front of the owner now is asked, over its open
 * stream, and what it says goes to that question alone: into no table, no event and no log.
 */
export class PhonePlace implements OwnerPlace {
  readonly #h: () => Host;
  readonly #devices: () => Devices;
  readonly #presence: PresenceBook;
  readonly #tell: (deviceId: string, askId: string) => void;
  readonly #asks: DeviceAsks<{ place: Point | null }>;

  constructor(o: {
    host: () => Host;
    devices: () => Devices;
    presence: PresenceBook;
    tell: (deviceId: string, askId: string) => void;
  }) {
    this.#h = o.host;
    this.#devices = o.devices;
    this.#presence = o.presence;
    this.#tell = o.tell;
    this.#asks = new DeviceAsks(() => o.host().clock);
  }

  async now({ threadId, signal }: Parameters<OwnerPlace['now']>[0]): Promise<Point | null> {
    const deviceId = this.#inFront(threadId);
    if (deviceId === null) return null;
    const tell = (askId: string): void => {
      this.#tell(deviceId, askId);
    };
    const said = await this.#asks.ask({ deviceId, waitMs: WAIT_MS, signal, tell });
    return typeof said === 'string' ? null : said.place;
  }

  /** The phone answers. Only the one that was asked can, once, and while somebody still waits for it. */
  answer(deviceId: string, { askId, place }: PlaceAnswer): void {
    this.#asks.answer(deviceId, askId, { place: place ?? null });
  }

  /** The phone that the owner took up last, when this talk is not private to another device. */
  #inFront(threadId: string): string | null {
    const active = this.#presence.active().sort((a, b) => b.since - a.since);
    return this.#h().store.readTx((r) => {
      const phone = active.find(
        ({ deviceId }) =>
          this.#devices().find(r, deviceId)?.kind === 'phone' &&
          !isHeld(r, deviceId) &&
          new Visibility(r, deviceId).thread(threadId),
      );
      return phone?.deviceId ?? null;
    });
  }

  close(): void {
    this.#asks.close();
  }
}
