import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Similar } from '../../skills/similar.ts';
import { isAcknowledgement } from '../pass/own-words.ts';
import { isVector } from '../retrieve/vectors.ts';
import { masked } from '../secrets.ts';
import type { Embedder } from '../types.ts';
import { MOST_QUESTION, type OneQuestion } from './one-question.ts';

/** A question waits at most for this many texts. */
const BATCH = 8;
/** After a sign that a question may come, nothing else is made for this long. */
const GIVE_WAY_MS = 2_000;
const MOST_CHARS = 1_000;

type Direction = Float64Array;
/** A vector as it is seen from the middle, one long. */
function seenFrom(middle: Direction | null, v: ArrayLike<number>): Direction {
  const one = (x: Direction): Direction => {
    const length = Math.hypot(...x) || 1;
    return x.map((n) => n / length);
  };
  const plain = one(Float64Array.from(v));
  return middle === null ? plain : one(plain.map((n, i) => n - (middle[i] ?? 0)));
}

export interface MeaningsParts {
  clock: Clock;
  log: () => Logger;
  embedder: () => Embedder;
  question: OneQuestion;
}

/**
 * Says how near the owner's words are to those of the skills. The vectors of the skills are held in memory and made behind
 * the questions, when a skill is saved or the model has woken; at a question there is one text to make, which recall needs
 * as well. Asleep, late or without a model it says nothing, and the words alone decide.
 */
export class Meanings implements Similar {
  readonly #p: MeaningsParts;
  #known = new Map<string, Int8Array>();
  /** The sentences whose middle all others are seen from, and what was made of them. */
  #talk: readonly string[] = [];
  #middle: Direction | null = null;
  readonly #seen = new Map<string, Direction>();
  /** What the skills say, and has no vector yet. */
  #missing = new Set<string>();
  /** The model takes them not. They are not tried again before it wakes the next time. */
  #refused = new Set<string>();
  #isUp = false;
  /** A fault is told once for each time that the model wakes. */
  #isTold = false;
  #isMaking = false;
  #from = 0;
  #current: AbortController | null = null;

  constructor(p: MeaningsParts) {
    this.#p = p;
  }

  get size(): number {
    return this.#known.size + this.#missing.size + this.#refused.size;
  }

  /** How many sentences wait for their vector. */
  get missing(): number {
    return this.#missing.size;
  }

  know(texts: readonly string[], o: { soon: boolean; talk: readonly string[] }): void {
    const all = new Set(texts);
    this.#known = new Map([...this.#known].filter(([t]) => all.has(t)));
    this.#refused = new Set([...this.#refused].filter((t) => all.has(t)));
    this.#missing = new Set([...all].filter((t) => !this.#known.has(t) && !this.#refused.has(t)));
    this.#talk = o.talk;
    this.#look();
    if (this.#missing.size === 0) return;
    if (o.soon && !this.#isUp) this.#p.embedder().wake();
    void this.#make();
  }

  async near(
    said: string,
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly (number | null)[] | null> {
    if (!this.#isUp || isAcknowledgement(said)) return null;
    this.asked();
    let question: Int8Array | undefined;
    try {
      // The same text that recall asks for, so that it is made once.
      [question] = await this.#p.question.embed([masked(said).slice(0, MOST_QUESTION)], signal);
    } catch {
      return null; // it has just gone to sleep, or fails, which its own report says
    }
    // From half of the middle everything looks different, and what is near enough is fitted to the whole.
    if (!isVector(question) || this.#talk.some((t) => this.#missing.has(t))) return null;
    const of = seenFrom(this.#middle, question);
    const near = texts.map((t) => {
      const v = this.#directionOf(t);
      if (v !== null)
        return Math.min(
          1,
          Math.max(
            0,
            v.reduce((sum, n, i) => sum + n * (of[i] ?? 0), 0),
          ),
        );
      if (!this.#refused.has(t)) this.#missing.add(t);
      return null;
    });
    void this.#make();
    return near;
  }

  #directionOf(text: string): Direction | null {
    const v = this.#known.get(text);
    if (v === undefined) return null;
    const seen = this.#seen.get(text) ?? seenFrom(this.#middle, v);
    this.#seen.set(text, seen);
    return seen;
  }
  /** Finds the middle anew, from which everything has to be seen again. */
  #look(): void {
    this.#seen.clear();
    const all = this.#talk.flatMap((t) => this.#known.get(t) ?? []).map((v) => seenFrom(null, v));
    const sum = (i: number): number => all.reduce((n, v) => n + (v[i] ?? 0), 0);
    this.#middle =
      all.length === 0 ? null : (all[0] ?? new Float64Array()).map((_, i) => sum(i) / all.length);
  }

  /** A question may come soon: what is being made stops for it. */
  asked(): void {
    this.#from = this.#p.clock.elapsed() + GIVE_WAY_MS;
    this.#current?.abort();
  }
  woken(): void {
    this.#isUp = true;
    this.#isTold = false;
    for (const t of this.#refused) this.#missing.add(t);
    this.#refused.clear();
    void this.#make();
  }
  slept(): void {
    this.#isUp = false;
    this.#current?.abort();
  }

  async #make(): Promise<void> {
    if (this.#isMaking || !this.#isUp) return;
    this.#isMaking = true;
    try {
      while (this.#isUp && this.#missing.size > 0) {
        const rest = this.#from - this.#p.clock.elapsed();
        if (rest > 0) await new Promise<void>((go) => this.#p.clock.setTimer(rest, go));
        else await this.#take([...this.#missing].slice(0, BATCH));
      }
    } finally {
      this.#isMaking = false;
    }
  }
  /** Makes these. When the model refuses them together, each is asked for alone. */
  async #take(texts: readonly string[]): Promise<void> {
    const stop = new AbortController();
    this.#current = stop;
    try {
      const short = texts.map((t) => t.slice(0, MOST_CHARS));
      const made = await this.#p.embedder().embed(short, stop.signal);
      for (const [i, t] of texts.entries()) {
        const v = made[i];
        // One that no skill says any more meanwhile is not kept.
        if (this.#missing.delete(t) && isVector(v)) this.#known.set(t, v);
      }
      if (texts.some((t) => this.#talk.includes(t))) this.#look();
      return;
    } catch (e) {
      if (stop.signal.aborted || !this.#isUp) return;
      if (texts.length === 1) {
        if (!this.#isTold) this.#p.log().error('memory.meanings', e);
        this.#isTold = true;
        for (const t of texts) if (this.#missing.delete(t)) this.#refused.add(t);
        return;
      }
    }
    for (const t of texts) {
      if (stop.signal.aborted || !this.#isUp) return;
      if (this.#missing.has(t)) await this.#take([t]);
    }
  }
}
