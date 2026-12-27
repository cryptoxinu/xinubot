import { randomUUID } from 'node:crypto';
import type { PlaceAnswer } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host, PortMap } from '../host.ts';
import type { Devices } from './devices.ts';
import { isHeld } from './held.ts';
import type { PresenceBook } from './presence.ts';
import { Visibility } from './private.ts';

/** The first time the phone asks the owner whether it may say it. Later it takes a second or two. */
export const WAIT_MS = 20_000;

type OwnerPlace = PortMap['ownerPlace'];
type Point = NonNullable<PlaceAnswer['place']>;

interface Ask {
  deviceId: string;
  done: (place: Point | null) => void;
}

/**
 * Where the owner's phone is, for one question. Only the phone that is in front of the owner now is asked, over its open
 * stream, and what it says goes to that question alone: into no table, no event and no log.
 */
export class PhonePlace implements OwnerPlace {
  readonly #h: () => Host;
  readonly #devices: () => Devices;
  readonly #presence: PresenceBook;
  readonly #tell: (deviceId: string, askId: string) => void;
  readonly #asks = new Map<string, Ask>();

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
  }

  now({ threadId, signal }: Parameters<OwnerPlace['now']>[0]): Promise<Point | null> {
    const deviceId = this.#inFront(threadId);
    if (deviceId === null || signal.aborted) return Promise.resolve(null);
    const askId = randomUUID();
    return new Promise((resolve) => {
      const done = (place: Point | null): void => {
        if (!this.#asks.delete(askId)) return;
        timer.cancel();
        signal.removeEventListener('abort', stop);
        resolve(place);
      };
      const stop = (): void => {
        done(null);
      };
      const timer = this.#h().clock.setTimer(WAIT_MS, stop);
      signal.addEventListener('abort', stop);
      this.#asks.set(askId, { deviceId, done });
      this.#tell(deviceId, askId);
    });
  }

  /** The phone answers. Only the one that was asked can, once, and while somebody still waits for it. */
  answer(deviceId: string, { askId, place }: PlaceAnswer): void {
    const ask = this.#asks.get(askId);
    if (ask?.deviceId !== deviceId) throw new XinuError('not_found', 'nobody waits for this place');
    ask.done(place ?? null);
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
    for (const ask of [...this.#asks.values()]) ask.done(null);
  }
}
