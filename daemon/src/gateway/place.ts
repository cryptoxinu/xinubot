import { randomUUID } from 'node:crypto';
import type { MessageBlock, PlaceAnswer, PlaceAsked, PlacePurpose } from '@xinu/proto';
import { type Reader, findRun, isOwnersTurn } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host, PortMap } from '../host.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import { isHeld } from './held.ts';
import type { PlacePermission } from './place-permission.ts';
import type { PresenceBook } from './presence.ts';

/** So long a question waits for the phone. Then the bot goes on without it. */
export const WAIT_MS = 5_000;
/** How many steps of one degree the phone rounds to: a forecast needs no more than 11 kilometres. */
const STEPS: Readonly<Record<PlacePurpose, number>> = { weather: 10, places: 100 };

type OwnerPlace = PortMap['ownerPlace'];
type Point = NonNullable<PlaceAnswer['place']>;

interface Ask {
  deviceId: string;
  asked: PlaceAsked;
  /** When its time is up, by the clock that nobody sets. */
  ends: number;
  done: (place: Point | null) => void;
}

/**
 * Where the owner's phone is, for one question of the run that asks (R-589). Only the phone that the owner wrote on is
 * asked, over its open stream, and what it says goes to that question alone: into no table, no event and no log.
 */
export class PhonePlace implements OwnerPlace {
  readonly #h: () => Host;
  readonly #permission: PlacePermission;
  readonly #presence: PresenceBook;
  readonly #tell: (deviceId: string, asked: PlaceAsked) => void;
  readonly #asks = new Map<string, Ask>();

  constructor(o: {
    host: () => Host;
    permission: PlacePermission;
    presence: PresenceBook;
    tell: (deviceId: string, asked: PlaceAsked) => void;
  }) {
    this.#h = o.host;
    this.#permission = o.permission;
    this.#presence = o.presence;
    this.#tell = o.tell;
    // Locked, or another app in front: the phone does not say it then, and a question that is open ends.
    o.presence.onAway((id) => this.drop(id));
  }

  canAsk({ runId, threadId }: Parameters<OwnerPlace['canAsk']>[0]): boolean {
    return this.#phoneOf(runId, threadId) !== null;
  }

  now({ runId, threadId, purpose, signal }: Parameters<OwnerPlace['now']>[0]): Promise<Point | null> {
    const phone = signal.aborted ? null : this.#phoneOf(runId, threadId);
    if (phone === null) return Promise.resolve(null);
    const { deviceId, revision } = phone;
    const { clock } = this.#h();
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
      const timer = clock.setTimer(WAIT_MS, stop);
      signal.addEventListener('abort', stop);
      const asked: PlaceAsked = { askId, runId, purpose, revision, until: clock.now() + WAIT_MS };
      this.#asks.set(askId, { deviceId, asked, ends: clock.elapsed() + WAIT_MS, done });
      this.#tell(deviceId, asked);
    });
  }

  /** The phone answers. Only the one that was asked can, once, and while somebody still waits for it. */
  answer(r: Reader, deviceId: string, { askId, place }: PlaceAnswer): void {
    const ask = this.#asks.get(askId);
    if (ask?.deviceId !== deviceId) throw nobodyWaits();
    if (!this.#stillHolds(r, ask)) {
      ask.done(null);
      throw nobodyWaits();
    }
    const isRough = place === undefined || isRounded(place, STEPS[ask.asked.purpose]);
    // The plus takes the sign from a zero.
    ask.done(isRough && place !== undefined ? { lat: place.lat + 0, lon: place.lon + 0 } : null);
    if (!isRough) throw new XinuError('invalid_argument', 'the place says more than the question needs');
  }

  /** In time and under the same permission. Whatever else ends a question has taken it away already. */
  #stillHolds(r: Reader, { deviceId, asked, ends }: Ask): boolean {
    const isAllowed =
      this.#permission.revision(r) === asked.revision && this.#permission.phones(r).includes(deviceId);
    return isAllowed && this.#h().clock.elapsed() < ends;
  }

  /** The permission is gone or the phone has left the front, of one phone or of all: what is under way ends now. */
  drop(deviceId?: string): void {
    for (const ask of [...this.#asks.values()])
      if (deviceId === undefined || ask.deviceId === deviceId) ask.done(null);
  }

  /**
   * The phone that the owner wrote this run's message on, with the app open. A run that anything else has begun has none,
   * and a message from a Mac has no phone with it. What counts is that the owner has just written or spoken it themselves:
   * one that is only pasted asks for nothing. What the talk has read before, such as a map, takes nothing away from it.
   */
  #phoneOf(runId: string, threadId: string): { deviceId: string; revision: number } | null {
    const h = this.#h();
    const found = h.store.readTx((r) => {
      const run = findRun(r, runId);
      if (run === null || run.threadId !== threadId || !isOwnersTurn(run)) return null;
      const wrote = r
        .prepare("SELECT device_id, source, origin, blocks FROM messages WHERE run_id = ? AND role = 'owner'")
        .all([runId]);
      const [deviceId, ...others] = new Set(wrote.map((m) => m['device_id']));
      if (others.length > 0 || !wrote.some(isOwnersOwn)) return null;
      // Only a phone can be among those that signed.
      if (typeof deviceId !== 'string' || !this.#permission.phones(r).includes(deviceId)) return null;
      return isHeld(r, deviceId) ? null : { deviceId, revision: this.#permission.revision(r) };
    });
    const isInFront = this.#presence.active().some((d) => d.deviceId === found?.deviceId);
    return isInFront ? found : null;
  }

  close(): void {
    this.drop();
  }
}

/** Whether they wrote or spoke something in it. What was pasted, quoted or tapped on a view is somebody else's. */
const isOwnersOwn = (m: Readonly<Record<string, unknown>>): boolean =>
  m['source'] === 'owner' &&
  m['origin'] === 'owner' &&
  ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]).trim() !== '';

const nobodyWaits = (): XinuError => new XinuError('not_found', 'nobody waits for this place');
/** Whether it has no more digits than were asked for. */
const isRounded = ({ lat, lon }: Point, steps: number): boolean =>
  [lat, lon].every((n) => Math.round(n * steps) / steps === n);
