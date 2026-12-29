import type { Clock } from '../../ports.ts';
import type { VoiceUsed } from '../line.ts';
import { type OneTurn, READS, type Spoken } from './port.ts';
import { sameWords } from './same.ts';

/** A session that waits is used within this time. The services close one that is silent for longer. */
const FRESH_MS = 50_000;
/** So often something is read out anew when other words were spoken. */
const TRIES = 2;

/** All that one call has used, by the name under which each part has its price. */
export class Used {
  readonly #all = new Map<string, VoiceUsed['usage']>();
  add({ model, usage }: VoiceUsed): void {
    const b = this.#all.get(model);
    if (b === undefined) return void this.#all.set(model, usage);
    const units = { ...b.units };
    for (const [name, n] of Object.entries(usage.units) as [keyof typeof units, number][])
      units[name] = (units[name] ?? 0) + n;
    this.#all.set(model, {
      ...{ input: b.input + usage.input, output: b.output + usage.output, units },
      cachedRead: b.cachedRead + usage.cachedRead,
      cacheWrite: b.cacheWrite + usage.cacheWrite,
    });
  }
  list(): VoiceUsed[] {
    return [...this.#all].map(([model, usage]) => ({ model, usage }));
  }
}

/** Speaks for one call. A session is always open ahead, so that no answer waits for a connection. */
export class Mouth {
  readonly #clock: Clock;
  readonly #opens: () => Promise<OneTurn>;
  #ahead: { at: number; turn: Promise<OneTurn> } | null = null;
  /** What was read out already, or is being read, so that the same words are there at once. */
  readonly #read = new Map<string, Promise<Spoken>>();
  #isClosed = false;

  constructor(o: { clock: Clock; opens: () => Promise<OneTurn> }) {
    this.#clock = o.clock;
    this.#opens = o.opens;
  }

  async turn(text: string, signal: AbortSignal): Promise<Spoken> {
    if (this.#isClosed) throw new Error('the call is over');
    const one = await this.#next();
    this.#prepare();
    if (this.#isClosed || signal.aborted) {
      one.close();
      throw new Error('it was stopped');
    }
    return one.ask(text, signal);
  }
  /** These very words, or an error: other words than those are never given out. */
  reads(text: string, signal: AbortSignal): Promise<Spoken> {
    if (this.#isClosed) return Promise.reject(new Error('the call is over'));
    const known = this.#read.get(text);
    if (known !== undefined) return known;
    const work = this.#readNow(text, signal);
    this.#read.set(text, work);
    work.catch(() => this.#read.delete(text));
    return work;
  }
  async #readNow(text: string, signal: AbortSignal): Promise<Spoken> {
    for (let n = 0; n < TRIES; n += 1) {
      const spoken = await this.turn(READS(text), signal);
      if (spoken.sound.length > 0 && sameWords(spoken.words, text)) return { ...spoken, words: text };
    }
    throw new Error('the voice did not read the words as they stand');
  }

  async #next(): Promise<OneTurn> {
    const ahead = this.#ahead;
    this.#ahead = null;
    if (ahead !== null) {
      const turn = await ahead.turn.catch(() => null);
      if (turn !== null && this.#clock.now() - ahead.at < FRESH_MS) return turn;
      turn?.close();
    }
    if (this.#isClosed) throw new Error('the call is over');
    return this.#opens();
  }
  #prepare(): void {
    if (this.#isClosed || this.#ahead !== null) return;
    const turn = this.#opens();
    turn.catch(() => undefined);
    this.#ahead = { at: this.#clock.now(), turn };
  }
  close(): void {
    this.#isClosed = true;
    this.#read.clear();
    const ahead = this.#ahead;
    this.#ahead = null;
    void ahead?.turn.then(
      (t) => t.close(),
      () => undefined,
    );
  }
}
