import type { ErrorCode, VmLook } from '@xinu/proto';
import type { Sink, StreamWant, Viewer } from '../computers/types.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import { type GuestNode, isSilence } from './guest-node.ts';

/** Xinu Host sends a first picture at once, also of a still screen. One that has not come by then does not come. */
export const FIRST_PICTURE_MS = 10_000;
/**
 * A still screen sends nothing, and neither does one of which no picture can be made any more. So after this long without
 * one the want is said again: that costs no picture, and Xinu Host answers `timeout` when it could not make one (rule 33).
 */
export const STILL_MS = 30_000;

/** One time that the guest is there, by its attempt: another object after each loss, so what comes late finds nobody. */
export interface There {
  readonly id: number;
}

/** One place of the view that wants pictures. */
export interface Look {
  readonly viewer: Viewer;
  readonly sink: Sink;
  /** The guest does not rest while somebody looks. */
  readonly letGo: () => void;
  want: StreamWant;
  /** Null: nothing is captured for it now. */
  capture: Capture | null;
}

/** What Xinu Host was asked for, under a number that no other one gets. */
export interface Capture {
  readonly n: number;
  readonly at: There;
  readonly look: Look;
  /** The one before showed nothing. */
  readonly isSecond: boolean;
  isAsked: boolean;
  /** The newest want has not been sent yet. Of those before it nothing is kept. */
  isChanged: boolean;
  /** The want that waits is only a question whether there are pictures still. */
  isBeat: boolean;
  wantsKey: boolean;
  isOver: boolean;
  isClosed: boolean;
  /** A call is on its way. The next one waits for its answer, since Xinu Host keeps no order between two. */
  isBusy: boolean;
  hasPicture: boolean;
  limit: { cancel(): void } | null;
}

export interface CapturesParts {
  clock: Clock;
  node: GuestNode;
  /** Null while nobody can be asked. */
  there: () => There | null;
  /** Nobody answers, or there is no picture. That is `timeout`: somebody inside has answered and shows nothing. */
  lose(at: There, error: unknown, reason?: ErrorCode): void;
  /** An answer that changes nothing. */
  log(error: unknown): void;
}

/** The captures inside the guest. An answer or a failure belongs to the one that asked; of one that is over it is only logged. */
export class Captures {
  readonly #p: CapturesParts;
  readonly #open = new Map<number, Capture>();
  #n = 0;

  constructor(p: CapturesParts) {
    this.#p = p;
  }

  begin(look: Look, isSecond = false): void {
    const at = this.#p.there();
    if (at === null || look.capture !== null) return;
    this.#n += 1;
    const c: Capture = {
      ...{ n: this.#n, at, look, isSecond, isAsked: false, isChanged: false, isBeat: false },
      ...{ wantsKey: false, isOver: false, isClosed: false, isBusy: false, hasPicture: false, limit: null },
    };
    look.capture = c;
    this.#open.set(c.n, c);
    this.#step(c);
  }
  end(look: Look): void {
    const c = look.capture;
    if (c === null) return;
    this.#forget(c);
    this.#step(c);
  }
  changed({ capture: c }: Look): void {
    if (c === null) return;
    c.isChanged = true;
    this.#step(c);
  }
  keyframe({ capture: c }: Look): void {
    if (c === null) return;
    c.wantsKey = true;
    this.#step(c);
  }
  /** The guest is another one, or gone. Xinu Host ends what nobody wants any more by itself. */
  drop(): void {
    for (const c of [...this.#open.values()]) this.#forget(c);
  }

  /** The one that a picture is for. Null: it is over. */
  find(attempt: number, n: number): Capture | null {
    const c = this.#open.get(n);
    return c !== undefined && c.at === this.#p.there() && c.at.id === attempt ? c : null;
  }
  /** From now on it may be silent for as long as the screen stands still, and is asked now and then whether it does. */
  shown(c: Capture): void {
    c.hasPicture = true;
    this.#asksLater(c);
  }
  #asksLater(c: Capture): void {
    c.limit?.cancel();
    c.limit = this.#p.clock.setTimer(STILL_MS, () => {
      c.limit = null;
      c.isBeat = true;
      c.isChanged = true;
      this.#step(c);
    });
  }

  #forget(c: Capture): void {
    this.#open.delete(c.n);
    c.isOver = true;
    c.limit?.cancel();
    c.limit = null;
    c.look.capture = null;
  }

  #step(c: Capture): void {
    if (c.isBusy || c.at !== this.#p.there()) return;
    const isFirst = !c.isAsked;
    const { isBeat } = c;
    const call = this.#next(c);
    if (call === null) return;
    c.isBeat = false;
    c.isBusy = true;
    void call
      .then(
        () => {
          if (isFirst) this.#waitsForPicture(c);
          // A picture that came meanwhile has set the time anew.
          else if (isBeat && !c.isOver && c.limit === null) this.#asksLater(c);
        },
        (e: unknown) => {
          // Without the first one there is no picture at all, so any refusal of it counts.
          const isLost = this.#open.get(c.n) === c && (isFirst || isSilence(e));
          if (isLost) return isBeat ? this.#p.lose(c.at, e, 'timeout') : this.#p.lose(c.at, e);
          this.#p.log(e);
          if (isBeat && !c.isOver && c.limit === null) this.#asksLater(c);
        },
      )
      .then(() => {
        c.isBusy = false;
        this.#step(c);
      });
  }
  /** An end goes before all that waits. */
  #next(c: Capture): Promise<void> | null {
    const { node } = this.#p;
    const at = c.at.id;
    if (c.isOver) {
      if (!c.isAsked || c.isClosed) return null;
      c.isClosed = true;
      return node.close(at, c.n);
    }
    if (!c.isAsked || c.isChanged) {
      const isFirst = !c.isAsked;
      c.isAsked = true;
      c.isChanged = false;
      return isFirst ? node.subscribe(asked(c)) : node.want(asked(c));
    }
    if (!c.wantsKey) return null;
    c.wantsKey = false;
    return node.keyframe(at, c.n);
  }

  #waitsForPicture(c: Capture): void {
    if (c.isOver || c.hasPicture) return;
    c.limit = this.#p.clock.setTimer(FIRST_PICTURE_MS, () => {
      const { look } = c;
      if (c.isSecond) return this.#p.lose(c.at, new XinuError('timeout', 'no picture came'), 'timeout');
      this.end(look);
      this.begin(look, true);
    });
  }
}

const asked = ({ n, at, look: { viewer, want } }: Capture): VmLook => ({
  ...{ attempt: at.id, look: n, small: viewer.kind === 'small' },
  ...{ maxEdge: want.maxEdge, fps: want.fps, kbps: want.kbps },
});
