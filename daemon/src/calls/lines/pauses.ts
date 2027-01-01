import { PIECE, loudness, msOf } from './pcm.ts';

/** Quieter than this is never speech. */
const LEAST = 0.008;
/** Speech is so much louder than what is always there. */
const ABOVE = 3;
const BEGINS_MS = 60;
/** A pause of this length ends a sentence. Shorter ones are for breath. */
const ENDS_MS = 600;
/** What was heard right before a sentence belongs to it: the first sound of a word is quiet. */
const BEFORE_MS = 240;
/** No sentence lasts longer. What does is cut here, so that something is written of it. */
const LONGEST_MS = 20_000;

export interface Sentence {
  begins(): void;
  hears(pcm: Uint8Array): void;
  /** `ms`: so long it was. */
  ends(ms: number): void;
}

/** Hears where somebody begins to speak and where they pause. Only what lies between goes on, and only that costs money. */
export class Pauses {
  readonly #to: Sentence;
  #rest: Uint8Array = new Uint8Array();
  #before: Uint8Array[] = [];
  #floor = 0.002;
  #loudMs = 0;
  #quietMs = 0;
  #spokenMs = 0;
  /** While somebody speaks. */
  isOpen = false;
  /** So long nobody has said anything. */
  silentMs = 0;

  constructor(to: Sentence) {
    this.#to = to;
  }
  take(pcm: Uint8Array): void {
    const all = Buffer.concat([this.#rest, pcm]);
    let at = 0;
    for (; at + PIECE <= all.length; at += PIECE) this.#one(all.subarray(at, at + PIECE));
    this.#rest = all.subarray(at);
  }
  /** Nothing comes any more. */
  end(): void {
    if (this.isOpen) this.#close();
  }

  #one(piece: Uint8Array): void {
    const ms = msOf(piece.length);
    const level = loudness(piece);
    const isLoud = level > Math.max(LEAST, this.#floor * ABOVE);
    // It follows a quiet line at once, and a loud one so slowly that no sentence raises it.
    this.#floor = level < this.#floor ? this.#floor * 0.7 + level * 0.3 : Math.min(0.05, this.#floor * 1.001);
    this.#loudMs = isLoud ? this.#loudMs + ms : 0;
    this.#quietMs = isLoud ? 0 : this.#quietMs + ms;
    if (!this.isOpen) {
      this.silentMs += ms;
      this.#before.push(piece);
      if (msOf(this.#before.length * PIECE) > BEFORE_MS) this.#before.shift();
      if (this.#loudMs < BEGINS_MS) return;
      [this.isOpen, this.silentMs, this.#spokenMs] = [true, 0, 0];
      this.#to.begins();
      for (const x of this.#before.splice(0)) this.#to.hears(x);
      return;
    }
    this.#spokenMs += ms;
    this.#to.hears(piece);
    if (this.#quietMs >= ENDS_MS || this.#spokenMs >= LONGEST_MS) this.#close();
  }
  #close(): void {
    [this.isOpen, this.#loudMs] = [false, 0];
    this.#to.ends(this.#spokenMs);
  }
}
