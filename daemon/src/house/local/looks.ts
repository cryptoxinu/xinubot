import type { HouseEvent } from '@xinu/proto/house';
import type { Clock } from '../../ports.ts';
import type { HouseDriver, Piece } from '../ports.ts';
import { HouseError } from './fault.ts';

/** No look is longer, whatever `xinud` asks for (R-639). */
export const MOST_MS = 5 * 60_000;
/** So long after the last sign that the view is open nothing more goes out. */
export const UNSEEN_MS = 5_000;
/** A camera that shows nothing for so long has stopped: the last picture would pass for what is there now. */
export const STILL_MS = 10_000;
/** What is quicker or larger is left out. */
const GAP_MS = 60;
/** As large as a screen needs it. In base64 one that waits does not yet count as an app that is slow. */
export const MOST_PICTURE = 512 * 1024;
const MOST_SOUND = 64 * 1024;

type LookEvent = Extract<HouseEvent, { event: 'frame' | 'look_end' }>;
type Why = Extract<HouseEvent, { event: 'look_end' }>['why'];

export interface LocalLooksOptions {
  clock: Clock;
  say: (e: LookEvent) => void;
  /** `xinud` has not taken what was said before. */
  isBehind: () => boolean;
}
export interface Begun {
  look: string;
  part: string;
  until: number;
  sound: boolean;
}
interface Look extends Begun {
  /** Both by `elapsed`. */
  endsAt: number;
  seenUntil: number;
  /** When a picture came last. Until one has, when it began. */
  shownAt: number;
  hasShown: boolean;
  stop: AbortController;
  timer: { cancel(): void };
}

/**
 * The looks at cameras that go on in `xinu-house`. Each ends here by the clock of this program, so that a camera is let go
 * also when `xinud` hangs. What a camera shows is handed on at once and kept nowhere.
 */
export class LocalLooks {
  readonly #o: LocalLooksOptions;
  readonly #on = new Map<string, Look>();

  constructor(o: LocalLooksOptions) {
    this.#o = o;
  }

  begin(b: Begun, driver: HouseDriver): void {
    if (driver.look === undefined || this.#on.has(b.look)) throw new HouseError('not_allowed');
    const now = this.#o.clock.elapsed();
    const look: Look = {
      ...b,
      endsAt: now + Math.min(b.until - this.#o.clock.now(), MOST_MS),
      ...{ seenUntil: now + UNSEEN_MS, shownAt: now, hasShown: false, stop: new AbortController() },
      timer: { cancel: () => undefined },
    };
    this.#on.set(b.look, look);
    this.#wait(look);
    if (!this.#on.has(b.look)) return;
    const tell = (p: Piece): void => this.#took(look, p);
    const over = (): void => this.#over(look, 'camera');
    // What a camera said when it failed is of outside, and stands in no log.
    driver.look(b.part, { sound: b.sound, tell, signal: look.stop.signal }).then(over, over);
  }
  /** The view is still open. A look that has ended is not taken up again: one more tap is a new one. */
  renew(id: string): void {
    const look = this.#on.get(id);
    if (look === undefined) throw new HouseError('not_known');
    if (this.#isOver(look)) return;
    look.seenUntil = this.#o.clock.elapsed() + UNSEEN_MS;
    this.#wait(look);
  }
  /** `xinud` has ended it, and hears nothing of it any more. */
  end(id: string): void {
    const look = this.#on.get(id);
    if (look !== undefined) this.#drop(look);
  }
  endAll(): void {
    for (const look of [...this.#on.values()]) this.#drop(look);
  }

  #took(look: Look, p: Piece): void {
    if (this.#on.get(look.look) !== look || this.#isOver(look)) return;
    const now = this.#o.clock.elapsed();
    if ('sound' in p) {
      // A camera may send it unasked. Without the owner's word it goes no further than this.
      if (!look.sound || p.sound.length > MOST_SOUND || this.#o.isBehind()) return;
      return this.#o.say({ event: 'frame', look: look.look, sound: textOf(p.sound) });
    }
    if (!isPicture(p.jpeg)) return;
    if (look.hasShown && now - look.shownAt < GAP_MS) return;
    [look.shownAt, look.hasShown] = [now, true];
    this.#wait(look);
    if (!this.#o.isBehind()) this.#o.say({ event: 'frame', look: look.look, picture: textOf(p.jpeg) });
  }

  /** What has ended it by now, whether or not its timer was called. */
  #isOver(look: Look): boolean {
    const now = this.#o.clock.elapsed();
    const why: Why | null =
      now >= look.endsAt
        ? 'time'
        : now >= look.seenUntil
          ? 'unseen'
          : now >= look.shownAt + STILL_MS
            ? 'camera'
            : null;
    if (why !== null) this.#over(look, why);
    return why !== null;
  }
  #wait(look: Look): void {
    look.timer.cancel();
    if (this.#isOver(look)) return;
    const next = Math.min(look.endsAt, look.seenUntil, look.shownAt + STILL_MS);
    look.timer = this.#o.clock.setTimer(next - this.#o.clock.elapsed(), () => this.#wait(look));
  }
  #over(look: Look, why: Why): void {
    if (this.#on.get(look.look) !== look) return;
    this.#drop(look);
    this.#o.say({ event: 'look_end', look: look.look, why });
  }
  #drop(look: Look): void {
    this.#on.delete(look.look);
    look.timer.cancel();
    look.stop.abort();
  }
}

const textOf = (data: Uint8Array): string =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
/** What a camera sends is of outside: only a whole JPEG of a size that a screen needs goes on. */
const isPicture = (d: Uint8Array): boolean =>
  d.length > 4 && d.length <= MOST_PICTURE && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff;
