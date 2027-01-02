import { pause } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import type { LineNews, LineSound, VoiceUsed } from '../line.ts';
import { FIRST, UNHEARD } from '../line.ts';
import { isMenu } from '../talk/hears.ts';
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
const NOTE_MS = 7000;
/** So long the words of a sentence may take once it was said, and so long the last ones are waited for at the end. */
const WRITES_MS = 8000;
const LAST_WORDS_MS = 2000;
/** What has no words after this long was no speech. */
const NOISE_MS = 3000;
/** Between the tries to have somebody who writes it down. */
const WAITS_MS = [500, 1000, 2000];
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

/** One sentence, from its first sound until its words are whole. */
interface Sentence {
  key: string;
  at: number;
  early: boolean;
  text: string;
  endedAt: number | null;
  /** Until when its last words are waited for. */
  waits: { cancel(): void } | null;
}

interface SideOrder {
  who: 'them' | 'owner';
  names: readonly string[];
  /** Another one for each sentence of the call, whoever says it. */
  key: () => string;
  tells: (news: News) => void;
  paused: () => void;
  /** Whether the bot has said nothing yet. */
  isEarly: () => boolean;
}

/** What one side says, written down. Nothing of it gets lost without a mark: where words are missing the line says so. */
class Side {
  readonly #p: RoomParts;
  readonly #o: SideOrder;
  readonly pauses: Pauses;
  #ear: Promise<Ear | null>;
  /** Which connection it is. What an earlier one still says counts no more. */
  #turn = 0;
  /** So often in a row a connection was lost at once. */
  #losses = 0;
  /** Those whose words are not whole yet, the oldest first. */
  #open: Sentence[] = [];
  #isClosed = false;
  #whole: (() => void) | null = null;
  /** Since the last words came, on the clock of the sound. */
  wordless = 0;

  constructor(p: RoomParts, o: SideOrder) {
    this.#p = p;
    this.#o = o;
    this.#ear = this.#connect(0);
    this.pauses = new Pauses({
      begins: () => this.#begins(),
      hears: (pcm) => {
        this.wordless += msOf(pcm.length);
        this.#to((e) => e.hears(pcm));
      },
      ends: () => {
        const last = this.#open.at(-1);
        this.#to(
          (e) => e.ends(),
          () => last !== undefined && this.#endsSentence(last),
        );
        o.paused();
      },
    });
  }
  /** `then`: also where nobody can write it down. */
  #to(fn: (ear: Ear) => void, then: () => void = () => undefined): void {
    void this.#ear.then((ear) => {
      if (ear !== null) fn(ear);
      then();
    });
  }
  get isPending(): boolean {
    return this.pauses.isOpen || this.#open.length > 0;
  }
  #begins(): void {
    const { key, isEarly } = this.#o;
    this.#open.push({
      key: key(),
      at: this.#p.clock.now(),
      early: isEarly(),
      text: '',
      endedAt: null,
      waits: null,
    });
    this.#to((e) => e.begins());
  }
  /** Its sound is over, and its last words are on their way. */
  #endsSentence(s: Sentence): void {
    s.endedAt = this.#p.clock.now();
    void this.#ear.then((ear) => {
      if (ear !== null) {
        if (this.#open.includes(s)) s.waits = this.#p.clock.setTimer(WRITES_MS, () => this.#breaks(s, false));
        return;
      }
      this.#breaks(s, true);
      // Nobody could be reached before, and perhaps now.
      if (!this.#isClosed) this.#again();
    });
  }
  /** Nobody waits for its words any more. */
  #closes(s: Sentence): void {
    s.waits?.cancel();
    this.#open = this.#open.filter((x) => x !== s);
  }
  /** What is not whole by now stays as it is, and says that it is not sure. `isHeard`: that something was said is certain. */
  #breaks(s: Sentence, isHeard: boolean): void {
    if (!this.#open.includes(s)) return;
    this.#closes(s);
    if (s.text !== '' || isHeard) this.#tells(s, { text: s.text === '' ? UNHEARD : s.text, broken: true });
    else this.#o.paused();
    if (this.#open.length === 0) this.#whole?.();
  }
  #tells({ key, at, early }: Sentence, o: { text: string; whole?: boolean; broken?: true }): void {
    const news = { is: 'heard' as const, who: this.#o.who, key, at, text: o.text, whole: o.whole ?? true };
    this.#o.tells({
      ...news,
      ...(o.broken === true ? { broken: true } : {}),
      ...(early ? { early: true } : {}),
    });
  }

  async #connect(wait: number): Promise<Ear | null> {
    this.#turn += 1;
    const turn = this.#turn;
    const { clock, ear, log } = this.#p;
    const o: EarOrder = {
      names: this.#o.names,
      heard: (text, isWhole) => {
        if (turn === this.#turn) this.#heard(text, isWhole);
      },
      lost: () => {
        if (turn === this.#turn && !this.#isClosed) this.#lost();
      },
    };
    for (const ms of [wait, ...WAITS_MS]) {
      if (ms > 0) await pause(clock, ms);
      if (this.#isClosed || turn !== this.#turn) return null;
      const made = await ear(o).catch(() => null);
      if (made !== null) {
        if (!this.#isClosed && turn === this.#turn) return made;
        made.close();
        return null;
      }
    }
    log('no_ear');
    return null;
  }
  #heard(text: string, isWhole: boolean): void {
    const now = this.#p.clock.now();
    // A noise is a sentence without words, and the words of the next one are not its.
    for (const before of this.#open.slice(0, -1)) {
      if (!isNoise(before, now)) break;
      this.#closes(before);
    }
    const [s] = this.#open;
    if (s === undefined) return;
    if (text !== '') {
      this.#losses = 0;
      this.wordless = 0;
      s.text = text;
    }
    if (!isWhole) return void (text !== '' && this.#tells(s, { text, whole: false }));
    if (text === '') return this.#breaks(s, false);
    this.#closes(s);
    this.#tells(s, { text });
    if (this.#open.length === 0) this.#whole?.();
  }
  /** The connection is gone, and with it what was not written down yet. The text goes on with whatever is said next. */
  #lost(): void {
    this.#p.log('ear_lost');
    for (const s of [...this.#open]) this.#breaks(s, true);
    this.#again();
    if (this.pauses.isOpen) this.#begins();
  }
  #again(): void {
    this.#ear = this.#connect(Math.min(500 * this.#losses, 4000));
    this.#losses += 1;
  }

  /** The owner stops in the middle of a word, as nothing more of them is heard here. */
  rests(): void {
    this.pauses.end();
  }
  /** Resolves once the last words are written down. `isNow`: nobody waits for them. */
  async close(isNow: boolean): Promise<void> {
    this.pauses.end();
    if (!isNow && this.#open.length > 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#whole = resolve;
      const late = this.#p.clock.setTimer(LAST_WORDS_MS, resolve);
      await promise;
      late.cancel();
    }
    this.#isClosed = true;
    for (const s of [...this.#open]) this.#breaks(s, false);
    void this.#ear.then((e) => e?.close());
  }
}
const isNoise = (s: Sentence, now: number): boolean =>
  s.text === '' && s.endedAt !== null && now - s.endedAt > NOISE_MS;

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
  #sentences = 0;
  /** The last words of those who have spoken, on their way. */
  readonly #last: Promise<void>[] = [];
  #note: Promise<string | null> | null = null;
  #isForgotten = false;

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
  /** The owner wants nothing of it kept. It only waits for its end now. */
  forget(): void {
    this.#isForgotten = true;
    this.#stop.abort();
    this.#p.mouth.close();
    this.#greeting?.cancel();
    this.#waitsForGreeting = false;
    this.#speaking = null;
    this.#news.length = 0;
    this.#held = null;
    this.#botSound = new Uint8Array();
    this.#note &&= Promise.resolve(null);
    for (const app of this.#apps) app.end();
    this.#apps.clear();
  }
  #tell(news: News): void {
    if (this.#isForgotten) return;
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
  joins(media: Media, lost?: () => void): void {
    if (this.isOver) return;
    this.answered();
    const isBack = this.#them !== null;
    const side =
      this.#them?.side ??
      new Side(this.#p, {
        ...{ who: 'them', names: this.#o.names, key: () => this.#key('them') },
        tells: (n) => this.#heard(n),
        paused: () => this.#greeted(),
        isEarly: () => !this.#isBegun,
      });
    this.#them = { media, side };
    media.onSound((pcm) => this.#theySay(pcm));
    media.onMark((name) => this.#spoken(name));
    media.onEnd(() => {
      // Whatever was under way there is not heard any more.
      if (this.#them?.media !== media || this.isOver) return;
      if (this.#speaking !== null) this.#spoken(this.#speaking.key, true);
      lost?.();
    });
    if (isBack) return;
    if (!this.#o.greets) return this.#begins();
    this.#waitsForGreeting = true;
    this.#greeting = this.#p.clock.setTimer(GREETS_MS, () => this.#greeted());
  }
  #greeted(): void {
    if (this.#waitsForGreeting && this.#them?.side.isPending === false) this.#begins();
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
    if (!this.#waitsForGreeting || news.is !== 'heard' || !news.whole) return;
    // A pause ends the audio. Only the final words tell whether a menu or a person answered.
    if (news.broken !== true && isMenu(news.text)) {
      this.#waitsForGreeting = false;
      this.#greeting?.cancel();
    } else this.#greeted();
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
    if (!this.#isForgotten) this.#held = spoken;
  }
  reads(text: string, signal?: AbortSignal): Promise<Spoken> {
    const stop = this.#stop.signal;
    return this.#p.mouth.reads(text, signal === undefined ? stop : AbortSignal.any([stop, signal]));
  }
  /** False: `signal` has ended before a sound of it went out, so none does. */
  async say({ key, text }: { key: string; text: string }, signal?: AbortSignal): Promise<boolean> {
    const held = this.#held;
    this.#held = null;
    const read =
      held !== null && held.words === text ? held : await unlessEnded(this.reads(text, signal), signal);
    // From here on nothing is waited for, so nobody can call it off between this look and the sound.
    if (read === null || signal?.aborted === true) return false;
    const { sound } = read;
    const them = this.#them;
    if (them === null || this.isOver || this.#isForgotten) throw new Error('nobody is on the line');
    // The owner has come while it was read out.
    if (this.#isOwnerOn) {
      this.#tell({ is: 'spoken', key, text: '', cut: true });
      return true;
    }
    this.#speaking = { key, text, ms: msOf(sound.length), at: this.#p.clock.now(), isCut: false };
    this.#botSound = Buffer.concat([this.#botSound, sound]);
    const second = bytesOf(1000);
    for (let at = 0; at < sound.length; at += second) them.media.play(sound.subarray(at, at + second));
    them.media.mark(key);
    return true;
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
  /** The service charges from pickup, even when a machine answers and no key is pressed. */
  ownerConnected(): void {
    if (!this.isOver) this.#tell({ is: 'owner_connected' });
  }
  /** Their telephone is there. It takes the call over once they press a key: a machine that answers for them does not. */
  ownerJoins(media: Media, asks: string, lost?: () => void): void {
    if (this.isOver) return;
    this.ownerConnected();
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
    media.onEnd(() => {
      if (this.#phone !== phone) return;
      if (lost === undefined) this.ownerLeaves(phone.media);
      else lost();
    });
  }
  ownerLeaves(media?: Media): void {
    const phone = this.#phone;
    if (phone === null || (media !== undefined && phone.media !== media)) return;
    this.#phone = null;
    phone.asks.abort();
    this.#last.push(phone.side.close(false));
    this.#tell({ is: 'owner', on: false });
  }
  /** The telephone that was rung for them is not there any more, whether or not they had answered it. */
  ownerGone(): void {
    if (this.#phone !== null) this.ownerLeaves();
    else if (!this.isOver) this.#tell({ is: 'owner', on: false });
  }
  #ownerSide(): Side {
    return new Side(this.#p, {
      ...{ who: 'owner', names: this.#o.names, key: () => this.#key('owner') },
      ...{ tells: (n) => this.#tell(n), paused: () => undefined },
      isEarly: () => false,
    });
  }
  /** The owner can come more than once, and by another way each time. No two sentences have one name. */
  #key(who: 'them' | 'owner'): string {
    this.#sentences += 1;
    return `${who}-${String(this.#sentences)}`;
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
        } else this.#appRests(app);
        return Promise.resolve();
      },
      close: () => {
        this.#appRests(app);
        app.end();
        this.#apps.delete(app);
      },
    };
  }

  #appRests(app: App): void {
    if (this.#speaker !== app) return;
    this.#speaker = null;
    this.#appSide?.rests();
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
    const isNow = asks === null;
    for (const side of [this.#them?.side, this.#appSide])
      if (side != null) this.#last.push(side.close(isNow));
    this.ownerLeaves();
    for (const app of this.#apps) app.end();
    this.#apps.clear();
    this.#note =
      seconds === 0 || isNow ? Promise.resolve(null) : Promise.all(this.#last).then(() => this.#writes(asks));
    void this.#note.finally(() => {
      this.#stop.abort();
      this.#p.mouth.close();
      this.#p.ends();
    });
    for (const go of [...this.#waiters]) go();
  }
  async #writes(asks: (lines: string) => string): Promise<string | null> {
    if (this.#isForgotten) return null;
    const lines = this.#news.flatMap((x) => {
      if (x.is === 'heard' && x.whole)
        return [
          `${x.who === 'them' ? 'They' : 'The owner'}: ${x.text}${x.broken === true ? ' (not heard to its end)' : ''}`,
        ];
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

/** Null as soon as the signal ends, whatever the work does then. */
function unlessEnded<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | null> {
  if (signal === undefined) return work;
  return new Promise((resolve, reject) => {
    const end = (): void => resolve(null);
    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', end));
  });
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
