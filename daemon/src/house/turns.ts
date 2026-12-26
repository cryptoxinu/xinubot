import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type LogRow, changedPart, writeLog } from './values.ts';

const MINUTE = 60_000;
/** So many turns of one part in a minute are each a row and an event. Of more, the last one stands for the rest. */
const MOST = 6;

interface Window {
  from: number;
  written: number;
  /** The newest turn that is not written yet, and how many before it never will be. */
  held: LogRow | null;
  leftOut: number;
  timer: { cancel(): void };
}

/**
 * The turns of each part as rows of the log and as events. A thing that cannot stop, such as a motion sensor in the
 * wind or a loose switch, fills neither: a minute keeps its first turns and its last one, with the number of those
 * between. What the part is now is not kept back: that is its state, which is written every time.
 */
export class Turns {
  readonly #o: { clock: Clock; store: () => Store };
  readonly #windows = new Map<string, Window>();

  constructor(o: { clock: Clock; store: () => Store }) {
    this.#o = o;
  }

  /** `isKept`: it is of the kind of which no change is ever left out. */
  add(t: Tx, l: LogRow, isKept: boolean): void {
    if (isKept) {
      this.flush(t, l.part);
      write(t, l);
      return;
    }
    const now = this.#o.clock.now();
    const w = this.#windowOf(l.part, now);
    if (w.held === null && w.written < MOST) {
      w.written += 1;
      write(t, l);
      return;
    }
    if (w.held === null)
      w.timer = this.#o.clock.setTimer(w.from + MINUTE - now, () =>
        this.#o.store().tx((x) => this.flush(x, l.part)),
      );
    else w.leftOut += 1;
    w.held = l;
  }
  #windowOf(part: string, now: number): Window {
    const there = this.#windows.get(part);
    if (there !== undefined && (there.held !== null || now - there.from < MINUTE)) return there;
    const w = { from: now, written: 0, held: null, leftOut: 0, timer: { cancel: () => undefined } };
    this.#windows.set(part, w);
    return w;
  }

  /** Writes what is held back, before something else is written of the part, and when its minute is over. */
  flush(t: Tx, part: string): void {
    const w = this.#windows.get(part);
    if (w === undefined || w.held === null) return;
    w.timer.cancel();
    write(t, w.leftOut === 0 ? w.held : { ...w.held, leftOut: w.leftOut });
    [w.held, w.leftOut] = [null, 0];
  }
  flushAll(t: Tx): void {
    for (const part of this.#windows.keys()) this.flush(t, part);
  }
  forget(part: string): void {
    this.#windows.get(part)?.timer.cancel();
    this.#windows.delete(part);
  }
}

function write(t: Tx, l: LogRow): void {
  writeLog(t, l);
  changedPart(t, l.part);
}
