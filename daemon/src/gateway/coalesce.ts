import type { Clock } from '../ports.ts';

const WAIT_MS = 50;
const FULL_BYTES = 1024;

export interface Delta {
  threadId: string;
  messageId: string;
  blockIndex: number;
  text: string;
}

interface Waiting {
  d: Delta;
  timer: { cancel(): void };
  /** Who came while the text waited, and how much of it was there already. */
  late: Map<object, number>;
}

/** Joins the text of one block for at most 50 ms or 1 KB (rule 18). What waits is dropped once the block is stored. */
export class Coalescer {
  readonly #clock: Clock;
  readonly #send: (d: Delta, late: ReadonlyMap<object, number>) => void;
  readonly #waiting = new Map<string, Waiting>();

  /** `late`: of whom the first so many characters are not meant. */
  constructor(clock: Clock, send: (d: Delta, late: ReadonlyMap<object, number>) => void) {
    this.#clock = clock;
    this.#send = send;
  }

  push(d: Delta): void {
    const key = `${d.messageId} ${d.blockIndex}`;
    let w = this.#waiting.get(key);
    if (w === undefined) {
      w = { d: { ...d }, timer: this.#clock.setTimer(WAIT_MS, () => this.#flush(key)), late: new Map() };
      this.#waiting.set(key, w);
    } else w.d.text += d.text;
    if (Buffer.byteLength(w.d.text) >= FULL_BYTES) this.#flush(key);
  }

  /** From now on somebody reads along. */
  joined(who: object): void {
    for (const w of this.#waiting.values()) w.late.set(who, w.d.text.length);
  }

  #flush(key: string): void {
    const w = this.#waiting.get(key);
    if (w === undefined) return;
    w.timer.cancel();
    this.#waiting.delete(key);
    this.#send(w.d, w.late);
  }

  /** The stored block, or without an index the whole message, stands in for the text that waits. */
  drop(messageId: string, blockIndex?: number): void {
    for (const [key, w] of this.#waiting) {
      if (w.d.messageId !== messageId || (blockIndex ?? w.d.blockIndex) !== w.d.blockIndex) continue;
      w.timer.cancel();
      this.#waiting.delete(key);
    }
  }

  close(): void {
    for (const w of this.#waiting.values()) w.timer.cancel();
    this.#waiting.clear();
  }
}
