import { pause } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import type { LineNews, LineSound, VoiceUsed } from '../line.ts';
import { FIRST } from '../line.ts';
import type { Mouth, Used } from '../voices/mouth.ts';
import type { Ear, EarOrder, Spoken } from '../voices/port.ts';
import type { Media } from './carrier.ts';
import { Pauses } from './pauses.ts';
import { PIECE, bytesOf, mixed, msOf } from './pcm.ts';

/** Whoever is called says something first. After this long of nothing the bot begins all the same. */
const GREETS_MS = 2500;
/** Sound of this length without a word in it is music. */
const MUSIC_MS = 8000;
/** The pieces for an app: often enough to sound at once, and not a message for each 20 ms. */
const APP_PIECE = 3 * PIECE;
/** What an app has not fetched after so long is left out. */
const APP_BYTES = bytesOf(2000);
/** Asks the owner to press a key, so that no machine of theirs takes a call over. */
const ASKS_MS = 6000;
const NOTE_MS = 8000;
const NEWS_KEPT = 5000;

type News = LineNews extends infer N
  ? N extends LineNews
    ? Omit<N, 'n' | 'at'> & { at?: number }
    : never
  : never;

export interface RoomParts {
  clock: Clock;
  mouth: Mouth;
  used: Used;
  ear: (o: EarOrder) => Promise<Ear>;
  log: (what: string) => void;
  /** Ends what else belongs to the call, once it is over. */
  ends: () => void;
}
export interface RoomOrder {
  /** Our own id. */
  callId: string;
  /** What code speaks before anything else, and whether the other side speaks before it. */
  first: string;
  greets: boolean;
  names: readonly string[];
}
export type How = 'done' | 'cut' | 'busy' | 'no_answer' | 'failed';

/** What one side says, written down. */
class Side {
  readonly #p: RoomParts;
  readonly #who: 'them' | 'owner';
  readonly #tells: (news: News) => void;
  readonly #ear: Promise<Ear | null>;
  readonly pauses: Pauses;
  #n = 0;
  #now = { key: '', at: 0, early: false };
  /** When the last words came, on the clock of the sound. */
  wordless = 0;

  constructor(
    p: RoomParts,
    o: {
      who: 'them' | 'owner';
      names: readonly string[];
      tells: (news: News) => void;
      paused: () => void;
      /** Whether the bot has said nothing yet. */
      isEarly: () => boolean;
    },
  ) {
    this.#p = p;
    this.#who = o.who;
    this.#tells = o.tells;
    this.#ear = this.#open(o.names);
    const to = (fn: (ear: Ear) => void): void =>
      void this.#ear.then((ear) => {
        if (ear !== null) fn(ear);
      });
    this.pauses = new Pauses({
      begins: () => {
        this.#n += 1;
        this.#now = { key: `${o.who}-${String(this.#n)}`, at: p.clock.now(), early: o.isEarly() };
        to((e) => e.begins());
      },
      hears: (pcm) => {
        this.wordless += msOf(pcm.length);
        to((e) => e.hears(pcm));
      },
      ends: () => {
        to((e) => e.ends());
        o.paused();
      },
    });
  }
  /** A connection that is lost is opened once more, and the text goes on with the next sentence. */
  async #open(names: readonly string[]): Promise<Ear | null> {
    /** The sentence that is being written, which can still be under way when the next one has begun. */
    let writing: { key: string; at: number; early: boolean } | null = null;
    const o: EarOrder = {
      names,
      heard: (text, isWhole) => {
        this.wordless = 0;
        writing ??= this.#now;
        const { key, at, early } = writing;
        if (isWhole) writing = null;
        const news = { is: 'heard' as const, who: this.#who, key, text, whole: isWhole, at };
        this.#tells(early ? { ...news, early } : news);
      },
      lost: () => this.#p.log('ear_lost'),
    };
    const once = (): Promise<Ear | null> => this.#p.ear(o).catch(() => null);
    const ear = (await once()) ?? (await once());
    if (ear === null) this.#p.log('no_ear');
    return ear;
  }
  close(): void {
    this.pauses.end();
    void this.#ear.then((e) => e?.close());
  }
}

/**
 * One call in this process: who hears whom, what is said, and what the talk is told of it. The other side, the bot, the
 * owner's telephone and their apps all meet here, so putting the owner in the place of the bot is one step, and there is no
 * moment in which nobody is on the line.
 */
export class Room {
  readonly #p: RoomParts;
  readonly #o: RoomOrder;
  readonly #news: LineNews[] = [];
  #n = 0;
  readonly #waiters = new Set<() => void>();
  readonly #apps = new Set<App>();
  readonly #stop = new AbortController();
  #them: { media: Media; side: Side } | null = null;
  #phone: { media: Media; side: Side; isOn: boolean; asks: AbortController } | null = null;
  #appSide: Side | null = null;
  /** The app of the owner that speaks. */
  #speaker: App | null = null;
  #speaking: { key: string; text: string; ms: number; at: number; isCut: boolean } | null = null;
  /** What the bot says and is still to be heard, for the apps that listen. */
  #botSound: Uint8Array = new Uint8Array();
  /** What was thought and is not said yet: its sound waits here. */
  #held: Spoken | null = null;
  #waitsForGreeting = false;
  #isBegun = false;
  #isMusic = false;
  #greeting: { cancel(): void } | null = null;
  #from: number | null = null;
  #over: { how: How; seconds: number } | null = null;
  #isAtLimit = false;
  #note: Promise<string | null> | null = null;

  constructor(p: RoomParts, o: RoomOrder) {
    this.#p = p;
    this.#o = o;
    // It is there before anybody answers.
    void this.reads(o.first).catch(() => p.log('no_first'));
  }
  get callId(): string {
    return this.#o.callId;
  }
  get isOver(): boolean {
    return this.#over !== null;
  }

  // -- What is known of the call

  state(): { connected: boolean } | { how: How; seconds: number } {
    return this.#over ?? { connected: this.#from !== null };
  }
  async news(after: number, signal: AbortSignal): Promise<LineNews[]> {
    const fresh = (): LineNews[] => this.#news.filter((x) => x.n > after);
    if (fresh().length === 0 && !this.isOver) await this.#something(signal);
    return fresh();
  }
  #something(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => {
        this.#waiters.delete(go);
        signal.removeEventListener('abort', go);
        resolve();
      };
      this.#waiters.add(go);
      signal.addEventListener('abort', go, { once: true });
      if (signal.aborted) go();
    });
  }
  #tell(news: News): void {
    this.#n += 1;
    this.#news.push({ n: this.#n, at: this.#p.clock.now(), ...news });
    if (this.#news.length > NEWS_KEPT) this.#news.shift();
    for (const go of [...this.#waiters]) go();
  }

  // -- The other side

  answered(): void {
    if (this.#from !== null || this.isOver) return;
    this.#from = this.#p.clock.now();
  }
  /** Their sound has come. */
  joins(media: Media): void {
    if (this.isOver) return;
    this.answered();
    const isBack = this.#them !== null;
    const side =
      this.#them?.side ??
      new Side(this.#p, {
        ...{ who: 'them', names: this.#o.names, tells: (n) => this.#heard(n) },
        paused: () => this.#greeted(),
        isEarly: () => !this.#isBegun,
      });
    this.#them = { media, side };
    media.onSound((pcm) => this.#theySay(pcm));
    media.onMark((name) => this.#spoken(name));
    media.onEnd(() => {
      // Whatever was under way there is not heard any more.
      if (this.#them?.media === media && this.#speaking !== null) this.#spoken(this.#speaking.key, true);
    });
    if (isBack) return;
    if (!this.#o.greets) return this.#begins();
    this.#waitsForGreeting = true;
    this.#greeting = this.#p.clock.setTimer(GREETS_MS, () => {
      if (!side.pauses.isOpen) this.#begins();
    });
  }
  #greeted(): void {
    if (this.#waitsForGreeting) this.#begins();
  }
  #begins(): void {
    this.#waitsForGreeting = false;
    this.#greeting?.cancel();
    if (this.isOver) return;
    this.#isBegun = true;
    this.#tell({ is: 'begins' });
    void this.say({ key: FIRST, text: this.#o.first }).catch(() => {
      this.#p.log('first_not_said');
      this.#tell({ is: 'spoken', key: FIRST, text: '', cut: true });
    });
  }
  #heard(news: News): void {
    if (this.#isMusic) this.#music(false);
    this.#tell(news);
  }
  #theySay(pcm: Uint8Array): void {
    const them = this.#them;
    if (them === null || this.isOver) return;
    them.side.pauses.take(pcm);
    if (!this.#isMusic && them.side.wordless >= MUSIC_MS) this.#music(true);
    else if (them.side.pauses.silentMs >= 3000) {
      // A noise now and then does not add up to music.
      them.side.wordless = 0;
      if (this.#isMusic) this.#music(false);
    }
    if (this.#phone?.isOn === true) this.#phone.media.play(pcm);
    const bot = this.#botSound.subarray(0, pcm.length);
    this.#botSound = this.#botSound.subarray(pcm.length);
    this.#toApps(bot.length === 0 ? pcm : mixed(pcm, bot), null);
  }
  #music(on: boolean): void {
    this.#isMusic = on;
    if (this.#them !== null) this.#them.side.wordless = 0;
    this.#tell({ is: 'music', on });
  }
  tone(): void {
    this.#tell({ is: 'tone' });
  }

  // -- The bot

  thinks(asks: string, signal: AbortSignal): Promise<Spoken> {
    return this.#p.mouth.turn(asks, AbortSignal.any([signal, this.#stop.signal]));
  }
  hold(spoken: Spoken): void {
    this.#held = spoken;
  }
  reads(text: string): Promise<Spoken> {
    return this.#p.mouth.reads(text, this.#stop.signal);
  }
  async say({ key, text }: { key: string; text: string }): Promise<void> {
    const held = this.#held;
    this.#held = null;
    const { sound } = held !== null && held.words === text ? held : await this.reads(text);
    const them = this.#them;
    if (them === null || this.isOver) throw new Error('nobody is on the line');
    // The owner has come while it was read out.
    if (this.#isOwnerOn) return this.#tell({ is: 'spoken', key, text: '', cut: true });
    this.#speaking = { key, text, ms: msOf(sound.length), at: this.#p.clock.now(), isCut: false };
    this.#botSound = Buffer.concat([this.#botSound, sound]);
    const second = bytesOf(1000);
    for (let at = 0; at < sound.length; at += second) them.media.play(sound.subarray(at, at + second));
    them.media.mark(key);
  }
  hush(): void {
    this.#waitsForGreeting = false;
    // Where the first sentences are left out, whatever is said from now on is an answer all the same.
    this.#isBegun = true;
    this.#greeting?.cancel();
    this.#botSound = new Uint8Array();
    if (this.#speaking === null) return;
    this.#speaking.isCut = true;
    this.#them?.media.clear();
    this.#spoken(this.#speaking.key, true);
  }
  #spoken(key: string, isCut = false): void {
    const s = this.#speaking;
    if (s?.key !== key) return;
    this.#speaking = null;
    const cut = isCut || s.isCut;
    this.#tell({ is: 'spoken', key, text: cut ? this.#heardOf(s) : s.text, cut });
  }
  /** As much of the words as there was time for. */
  #heardOf(s: { text: string; ms: number; at: number }): string {
    const words = s.text.split(' ');
    const part = s.ms === 0 ? 0 : Math.min(1, (this.#p.clock.now() - s.at) / s.ms);
    return words.slice(0, Math.floor(words.length * part)).join(' ');
  }

  // -- The owner

  get #isOwnerOn(): boolean {
    return this.#speaker !== null || this.#phone?.isOn === true;
  }
  /** Their telephone is there. It takes the call over once they press a key: a machine that answers for them does not. */
  ownerJoins(media: Media, asks: string): void {
    if (this.isOver) return;
    const side = this.#ownerSide();
    const phone = { media, side, isOn: false, asks: new AbortController() };
    this.#phone = phone;
    const ask = async (): Promise<void> => {
      const { sound } = await this.reads(asks);
      for (let n = 0; n < 4 && this.#phone === phone && !phone.isOn && !this.isOver; n += 1) {
        media.play(sound);
        await pause(this.#p.clock, msOf(sound.length) + ASKS_MS, phone.asks.signal);
      }
    };
    void ask().catch(() => this.#p.log('not_asked'));
    media.onKey(() => {
      if (phone.isOn || this.#phone !== phone) return;
      phone.isOn = true;
      phone.asks.abort();
      media.clear();
      this.#tell({ is: 'owner', on: true });
    });
    media.onSound((pcm) => {
      if (phone.isOn && this.#phone === phone) this.#ownerSays(pcm, side, null);
    });
    media.onEnd(() => this.ownerLeaves(phone.media));
  }
  ownerLeaves(media?: Media): void {
    const phone = this.#phone;
    if (phone === null || (media !== undefined && phone.media !== media)) return;
    this.#phone = null;
    phone.asks.abort();
    phone.side.close();
    this.#tell({ is: 'owner', on: false });
  }
  /** The telephone that was rung for them is not there any more, whether or not they had answered it. */
  ownerGone(): void {
    if (this.#phone !== null) this.ownerLeaves();
    else if (!this.isOver) this.#tell({ is: 'owner', on: false });
  }
  #ownerSide(): Side {
    return new Side(this.#p, {
      ...{ who: 'owner', names: this.#o.names, tells: (n) => this.#tell(n), paused: () => undefined },
      isEarly: () => false,
    });
  }
  #ownerSays(pcm: Uint8Array, side: Side, from: App | null): void {
    this.#them?.media.play(pcm);
    side.pauses.take(pcm);
    this.#toApps(pcm, from);
  }
  #toApps(pcm: Uint8Array, but: App | null): void {
    for (const app of this.#apps) if (app !== but) app.hears(pcm);
  }

  /** For one app: it hears all, and speaks once the owner has taken the call over there. */
  sound(): LineSound {
    if (this.isOver || this.#them === null) throw new Error('nobody is on the line');
    const app = new App();
    this.#apps.add(app);
    return {
      next: (signal) => app.next(signal),
      said: (pcm) => {
        if (this.#speaker === app && this.#appSide !== null) this.#ownerSays(pcm, this.#appSide, app);
      },
      speaks: (on) => {
        if (this.isOver) return Promise.reject(new Error('the call is over'));
        if (on) {
          this.#speaker = app;
          this.#appSide ??= this.#ownerSide();
        } else if (this.#speaker === app) this.#speaker = null;
        return Promise.resolve();
      },
      close: () => {
        if (this.#speaker === app) this.#speaker = null;
        app.end();
        this.#apps.delete(app);
      },
    };
  }

  // -- The end

  /** The time that was signed is over, and it is hung up for that. */
  atLimit(): void {
    this.#isAtLimit = true;
  }
  /**
   * `asks`: what is asked of the voice once more, so that the owner reads in a sentence what came of it. Null: there
   * is nothing to write, or this process ends and waits for nothing.
   */
  end(how: How, asks: ((lines: string) => string) | null): void {
    if (this.isOver) return;
    if (this.#speaking !== null) this.#spoken(this.#speaking.key, true);
    const seconds = this.#from === null ? 0 : Math.ceil((this.#p.clock.now() - this.#from) / 1000);
    const isLost = how === 'failed' || how === 'cut' || this.#isAtLimit;
    // Nobody had answered: then nothing was done, whoever hung up.
    const before = how === 'busy' || how === 'no_answer' ? how : 'failed';
    this.#over = { how: this.#from === null ? before : isLost ? 'cut' : 'done', seconds };
    this.#greeting?.cancel();
    this.#them?.side.close();
    this.#appSide?.close();
    this.ownerLeaves();
    for (const app of this.#apps) app.end();
    this.#apps.clear();
    this.#note = seconds === 0 || asks === null ? Promise.resolve(null) : this.#writes(asks);
    void this.#note.finally(() => {
      this.#stop.abort();
      this.#p.mouth.close();
      this.#p.ends();
    });
    for (const go of [...this.#waiters]) go();
  }
  async #writes(asks: (lines: string) => string): Promise<string | null> {
    const lines = this.#news.flatMap((x) => {
      if (x.is === 'heard' && x.whole) return [`${x.who === 'them' ? 'They' : 'The owner'}: ${x.text}`];
      return x.is === 'spoken' && x.text !== '' ? [`You: ${x.text}`] : [];
    });
    if (lines.length < 2) return null;
    const late = new AbortController();
    const timer = this.#p.clock.setTimer(NOTE_MS, () => late.abort());
    try {
      const { words } = await this.#p.mouth.turn(asks(lines.join('\n').slice(-8000)), late.signal);
      return words === '' ? null : words.slice(0, 600);
    } catch {
      return null;
    } finally {
      timer.cancel();
    }
  }
  note(): Promise<string | null> {
    return this.#note ?? Promise.resolve(null);
  }
  /** Once it is over the last sentence is waited for, as it costs something too. */
  async used(): Promise<VoiceUsed[]> {
    if (this.#note !== null) await this.#note;
    return this.#p.used.list();
  }
}

/** One app that listens. */
class App {
  #waits: Uint8Array = new Uint8Array();
  #isOver = false;
  #wake: (() => void) | null = null;

  hears(pcm: Uint8Array): void {
    if (this.#isOver) return;
    this.#waits = Buffer.concat([this.#waits, pcm]);
    // Old sound is of no use to somebody who listens now.
    if (this.#waits.length > APP_BYTES) this.#waits = this.#waits.subarray(this.#waits.length - APP_BYTES);
    if (this.#waits.length >= APP_PIECE) this.#wakes();
  }
  async next(signal: AbortSignal): Promise<Uint8Array | null> {
    while (!this.#isOver && !signal.aborted) {
      if (this.#waits.length >= APP_PIECE) {
        const all = this.#waits;
        this.#waits = new Uint8Array();
        return all;
      }
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
        signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    return null;
  }
  end(): void {
    this.#isOver = true;
    this.#wakes();
  }
  #wakes(): void {
    this.#wake?.();
    this.#wake = null;
  }
}
