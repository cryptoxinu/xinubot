import type { CallAgreed, CallNeed } from '@xinu/proto';
import { pause } from '../../clock.ts';
import type { Reader } from '../../engine/rows.ts';
import { asked } from '../look.ts';
import { FIRST, type LineNews, type LineSound, type Phone, type Thought, UNHEARD } from '../line.ts';
import type { CallParts } from '../parts.ts';
import * as hears from './hears.ts';
import { type TalkRow, findTalk, linesAfter, putLine, setTalk } from './lines.ts';
import type { Live } from './live.ts';
import { type Became, type Promised, type Reply, type Stands, readReply } from './reply.ts';
import { type Signed, agreedIn, claimsSet, forbids, owedIn } from './says.ts';
import * as words from './words.ts';

/** So long the other side is asked to wait for the owner (R-697). */
export const OWNER_MS = 20_000;
/** So long an app that speaks may be gone before the bot goes on in its place. */
export const APP_GONE_MS = 2500;
const THINK_MS = 15_000;
const SAY_MS = 10_000;
const NEWS_MS = 30_000;
const FILLER_MS = 1500;
const SILENCE_MS = 8000;
const PATIENCE_MS = 90_000;
const TONE_MS = 10_000;
/** So long the end of a call waits for a promise that is just being written down. */
const KEEPING_MS = 20_000;
/** Longer than any sentence takes that may be said. */
const SPOKEN_MS = 40_000;
/** So long before its end the bot comes to one by itself. */
const LAST_MS = 25_000;
const AGAIN_MS = 1000;

export interface TalkOrder {
  callId: string;
  serviceId: string;
  way: 'out' | 'in';
  /** Whom the bot speaks for, and the number that may be told. */
  name: string;
  callback: string;
  /** Where they are rung now, which can be another number since the sheet. Null: nowhere. */
  rings: () => string | null;
  signed: Signed | null;
  /** The first sentences, which the line has spoken by itself. A machine that takes messages hears them once more. */
  opening: string;
  mostSeconds: number;
  brief: () => string;
  /** What code has given it to say, as the free times. */
  given: () => readonly string[];
  /** Does what was promised to a caller, before a word of it is said. */
  keep?: (p: Promised) => Promise<Became>;
  /** Notes at once what code owes a caller by itself, and lets go of it when the owner has come. */
  owes?: (what: { kind: 'message' | 'call_back'; what: string }) => string | null;
  letGo?: (id: string) => void;
  /** Who they say they are and what they want. */
  heeds?: (r: Pick<Reply, 'caller' | 'flag'>) => void;
  /** It is about to be said on the line that the owner comes. */
  calls: (need: CallNeed) => void;
  /** The card has to be drawn again. */
  changed: () => void;
  /** Ends the call at the service. */
  hangUp: () => void;
}
export interface TalkEnd {
  wantsNoCalls: boolean;
  isSpam: boolean;
  /** Nobody spoke but a machine that takes messages, and whether the message is on it. */
  isMachine: boolean;
  message: 'none' | 'left' | 'full' | 'unsure';
  /** It is not the number of whom the sheet names, or nobody's. */
  isElsewhere: 'wrong' | 'gone' | null;
  /** So long the telephone of the owner was on the line too, which costs as much as the first. */
  ownerSeconds: number;
}

type Timer = 'filler' | 'silence' | 'needs' | 'tone' | 'spoken' | 'last' | 'app';
type Mode = 'bot' | 'owner';
/** What holds only once these words were heard: an agreement, or that something was written down. */
interface Sets {
  agreed: readonly CallAgreed[];
  /** Until then it says so to the owner. */
  doubts: readonly string[];
  /** Said once more when it was not heard to its end. */
  again?: string;
}
const unheard = (what: string): string => `Nobody can say whether they heard it: ${what}`;
const ASKED: Readonly<Record<CallNeed, string | null>> = {
  who: 'They asked who or what was speaking. Nobody told them.',
  asked: 'They wanted to speak with you.',
  urgent: null,
};

/**
 * One call that is talked through, from the first word to the last. Everything that happens comes through one queue, one
 * after the other: what the line says, what was thought, the clock, and the owner. What it ends by is not here: the time
 * and the money that were signed are held by the service and by whoever began this.
 */
export class Talk {
  readonly #p: CallParts;
  readonly #o: TalkOrder;
  readonly #phone: Phone;
  readonly #live: Live;
  readonly #stop = new AbortController();
  readonly #timers = new Map<Timer, { cancel(): void }>();
  readonly #queue: (() => void)[] = [];
  #wake: (() => void) | null = null;
  /** What is sent to the line, in its order. */
  #sends: Promise<void> = Promise.resolve();

  #mode: Mode = 'bot';
  /** What is being spoken now, and whether the call ends with it. */
  #speaking: { key: string; ends: boolean } | null = { key: FIRST, ends: false };
  #thinking: AbortController | null = null;
  #needs: CallNeed | null = null;
  #n = 0;
  /** Rises whenever the other side has said something whole. */
  #turn = 0;
  #whispers: string[] = [];
  #heard: string[] = [];
  /** The last thing that they have said whole. */
  #last = '';
  /** What was said in an emergency, from the first word on. */
  #urgent: string[] = [];
  /** By the line that says it. */
  readonly #sets = new Map<string, Sets>();
  /** Doubts that an agreement of the same line of the sheet has settled later. */
  #open: { signed: string; doubt: string }[] = [];
  /** Written down, and not heard yet: it comes with the next words. */
  #untold: { says: string; sets: Sets } | null = null;
  /**
   * The appointment that was written down last, so it may be spoken of. Null from the moment on that another one is asked
   * for, until that one is written down too, and once the owner has taken it back.
   */
  #stands: Stands | null = null;
  /**
   * By the line that says it: what stood when it was put into words, what is left of these words without it, and how the
   * words are called off while they are read out.
   */
  readonly #leans = new Map<string, { on: string; rest: string; isNotes: boolean; cut: AbortController }>();
  /** Lines that say of something that it stands, and it was taken back. None of them goes out any more. */
  readonly #void = new Set<string>();
  /** So many appointments were to be made or moved. */
  #asksOfSet = 0;
  #keeping: Promise<void> = Promise.resolve();
  /** What code has noted for them while they wait for the owner. */
  #owed: string | null = null;
  /** What the owner reads of that as long as they have not come. */
  #asked: string | null = null;
  #heardMenu = false;
  #waits = false;
  #patience = false;
  #voicemail: 'no' | 'greets' | 'left' = 'no';
  #isEnding = false;
  #asksStill = 0;
  #fillers = 0;
  /** Whoever is called says hello before the first sentences begin, and is not taken for somebody who interrupts them. */
  #isBegun = false;
  /** The sentence that notes are taken was cut off, so it comes with the next words. */
  #owesNotes = false;
  /** Only a menu has heard the first sentences, so whoever comes after it hears them once more. */
  #owesFirst = false;
  /** Somebody has spoken, and no menu. */
  #hasTalked = false;
  /** So often in a row nothing of what they said was understood. */
  #unheard = 0;
  /** So many orders to ring the owner are on their way. What is told of a telephone before that is not of this one. */
  #rings = 0;
  #ownerFrom: number | null = null;
  #app: LineSound | null = null;
  /** Tells that app that it is not the one who speaks any more. */
  #lost: (() => void) | null = null;
  readonly #end: TalkEnd = {
    ...{ wantsNoCalls: false, isSpam: false, isMachine: false, isElsewhere: null },
    ...{ message: 'none' as const, ownerSeconds: 0 },
  };

  constructor(p: CallParts, o: { order: TalkOrder; phone: Phone; live: Live }) {
    this.#p = p;
    this.#o = o.order;
    this.#phone = o.phone;
    this.#live = o.live;
  }

  /** Until `stop`. It never throws: whatever goes wrong here leaves a call that its limits still end. */
  async run(): Promise<TalkEnd> {
    const { signal } = this.#stop;
    const news = this.#listen(signal);
    while (!signal.aborted) {
      const next = this.#queue.shift();
      if (next === undefined) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        continue;
      }
      try {
        next();
      } catch (e) {
        this.#p.log().error('calls.talk', e);
      }
    }
    await news;
    await this.#sends;
    // What stands in a calendar by now is told to the owner, also when nobody was left to hear it.
    await asked(this.#p.clock, () => this.#keeping, { ms: KEEPING_MS }).catch(() => undefined);
    return this.result();
  }
  /** After the last news of the line: words that were heard to their end count, however late that was told. */
  closes(): void {
    const talk = this.#row();
    if (talk === null || this.#sets.size === 0) return;
    const said = this.#p.store().readTx((r) => this.#keysOf(r).filter(({ state }) => state === 'said'));
    for (const { key } of said) this.#wasHeard(key, false);
  }
  #keysOf(r: Reader): { key: string; state: string }[] {
    return r
      .prepare("SELECT line_key, state FROM call_lines_now WHERE call_id = ? AND who = 'bot'")
      .all([this.#o.callId])
      .map((x) => ({ key: String(x['line_key']), state: String(x['state']) }));
  }
  /** Somebody has answered. The time that was signed counts from here. */
  begun(): void {
    this.#timer('last', Math.max(5000, this.#o.mostSeconds * 1000 - LAST_MS), () => this.#isLast());
  }
  /** The owner speaks on it in the place of the bot. */
  get isOwnerOn(): boolean {
    return this.#mode === 'owner';
  }
  /** This process ends: a last word, and the call ends with it. False: nobody would hear one. */
  leaves(): boolean {
    if (!this.#isBegun || this.#mode === 'owner' || this.#stop.signal.aborted) return false;
    this.#do(() => {
      if (this.#isEnding) return;
      if (this.#speaking !== null) this.#hush();
      this.#thinking?.abort();
      this.#thinking = null;
      this.#clear('needs', 'silence', 'filler', 'tone');
      this.#say(words.HAS_TO_GO, { ends: true });
    });
    return true;
  }
  /** The line is over, or this process ends. */
  stop(): void {
    this.#thinking?.abort();
    for (const t of this.#timers.values()) t.cancel();
    this.#timers.clear();
    this.#stop.abort();
  }
  result(): TalkEnd {
    const now = this.#p.clock.now();
    const open = this.#ownerFrom === null ? 0 : Math.max(0, Math.ceil((now - this.#ownerFrom) / 1000));
    return { ...this.#end, ownerSeconds: this.#end.ownerSeconds + open };
  }

  // -- What the owner does

  /**
   * The owner has taken back the appointment at this time, so from now on nothing says that it stands: no words that are
   * thought of later, none that wait for the line, and none that are being spoken.
   */
  takenBack(when: string): void {
    if (this.#stands?.says.includes(when) === true) this.#stands = null;
    if (this.#untold?.says.includes(when) === true) this.#untold = null;
    // Words that they talk into now are not said once more either.
    for (const [key, { agreed, doubts, again }] of this.#sets)
      if (again?.includes(when) === true) this.#sets.set(key, { agreed, doubts });
    this.#whispers = this.#whispers.filter((w) => !w.includes(when));
    // At once, and not after what is in the queue: the line may be about to get them.
    for (const [key, { on, cut }] of this.#leans) {
      if (!on.includes(when)) continue;
      this.#void.add(key);
      // The voice may be reading them out just now. The order to be silent would wait for its end.
      cut.abort();
    }
    this.#do(() => {
      const speaking = this.#speaking;
      if (speaking === null || !this.#void.has(speaking.key)) return;
      const { rest, isNotes } = this.#leans.get(speaking.key) ?? { rest: '', isNotes: false };
      this.#hush();
      // The call may have been about to end with these words.
      this.#isEnding = false;
      this.#owesNotes ||= isNotes;
      // They have asked for it, and have not heard to the end what became of it.
      this.#owes('call_back');
      this.#say(`${words.LATER} ${rest}`, { ends: speaking.ends });
    });
  }
  /** For the bot alone. It widens nothing: what may be said and agreed to is held by code. */
  whisper(text: string): void {
    this.#do(() => {
      this.#whispers.push(text);
      if (this.#mode === 'bot' && this.#speaking === null && this.#needs === null && !this.#waits)
        this.#think();
    });
  }
  /** Rings the telephone of the owner. The bot goes on until they are there. */
  ringOwner(): void {
    this.#do(() => {
      if (this.#mode === 'owner' || this.#row()?.owner === 'called') return;
      this.#set({ owner: 'called', by: 'phone' });
      this.#rings += 1;
      const ring = async (): Promise<void> => {
        const number = this.#o.rings();
        if (number === null) throw new Error('there is no number of the owner');
        await this.#phone.line.ringOwner(this.#o.serviceId, number);
        this.#rings -= 1;
      };
      this.#send(ring, () => {
        this.#rings -= 1;
        // The bot goes on as if nothing had been asked. A telephone that rings all the same is not left ringing.
        this.#send(() => this.#phone.line.letOwnerGo(this.#o.serviceId));
        this.#do(() => this.#notAnswered('Your telephone could not be rung'));
      });
    });
  }
  /**
   * The owner speaks in an app. The line lets them in first, and only then the bot falls silent: when it cannot, nothing
   * has changed for the other side.
   */
  async takeInApp(sound: LineSound, lost: () => void = () => undefined): Promise<void> {
    if (this.#stop.signal.aborted) throw new Error('the call is over');
    await sound.speaks(true);
    this.#do(() => {
      this.#clear('app');
      const before = this.#app;
      this.#app = sound;
      this.#lost?.();
      this.#lost = lost;
      // One voice at a time: another app of the owner gives way.
      if (before !== null && before !== sound) this.#send(() => before.speaks(false));
      if (this.#row()?.by === 'phone') this.#send(() => this.#phone.line.letOwnerGo(this.#o.serviceId));
      this.#ownerIsOn('app');
    });
  }
  /** For one app, to listen. */
  sound(): Promise<LineSound> {
    return this.#phone.line.sound(this.#o.serviceId);
  }
  /** `gone`: the connection of the app was lost, and it may come back in a moment. */
  leftApp(sound: LineSound, how: 'gives' | 'gone'): void {
    this.#do(() => {
      if (this.#app !== sound) return;
      if (how === 'gives') return this.#botGoesOn(false);
      this.#timer('app', APP_GONE_MS, () => this.#app === sound && this.#botGoesOn(true));
    });
  }
  handBack(): void {
    this.#do(() => {
      if (this.#mode !== 'owner') return;
      if (this.#row()?.by === 'phone') this.#send(() => this.#phone.line.letOwnerGo(this.#o.serviceId));
      this.#botGoesOn(false);
    });
  }

  // -- The queue, the clock and the rows

  #do(fn: () => void): void {
    this.#queue.push(fn);
    this.#wake?.();
    this.#wake = null;
  }
  #timer(name: Timer, ms: number, fn: () => void): void {
    this.#timers.get(name)?.cancel();
    this.#timers.set(
      name,
      this.#p.clock.setTimer(ms, () => {
        this.#timers.delete(name);
        this.#do(fn);
      }),
    );
  }
  #clear(...names: Timer[]): void {
    for (const name of names) {
      this.#timers.get(name)?.cancel();
      this.#timers.delete(name);
    }
  }
  /** One order to the line after the other. One that fails changes nothing for those after it. */
  #send(fn: (signal: AbortSignal) => Promise<void>, failed?: () => void, done?: () => void): void {
    this.#sends = this.#sends.then(async () => {
      try {
        await asked(this.#p.clock, fn, { ms: SAY_MS });
      } catch (e) {
        this.#p.log().info('calls.line', { why: e instanceof Error ? e.name : 'failed' });
        failed?.();
        return;
      }
      done?.();
    });
  }
  #row(): TalkRow | null {
    return this.#p.store().readTx((r) => findTalk(r, this.#o.callId));
  }
  #set(change: Parameters<typeof setTalk>[2]): void {
    this.#p.store().tx((t) => setTalk(t, this.#o.callId, change));
    this.#o.changed();
  }
  #write(key: string, who: 'bot' | 'note', text: string, state: 'hearing' | 'said' | 'cut'): void {
    const now = this.#p.clock.now();
    this.#p.store().tx((t) => putLine(t, this.#o.callId, { key, who, text, state, at: now }, now));
    this.#live.tell(this.#o.callId);
  }

  // -- What the line says

  async #listen(signal: AbortSignal): Promise<void> {
    let after = this.#row()?.cursor ?? 0;
    while (!signal.aborted) {
      const all = await asked(this.#p.clock, (s) => this.#phone.line.news(this.#o.serviceId, after, s), {
        ...{ signal, ms: NEWS_MS },
      }).catch(() => null);
      if (signal.aborted) return;
      const fresh = all?.filter((x) => x.n > after) ?? [];
      // A line that has nothing more to say of this call answers at once, and nobody else would get a turn.
      if (fresh.length === 0) {
        await pause(this.#p.clock, all === null ? AGAIN_MS : 20, signal);
        continue;
      }
      after = Math.max(...fresh.map((x) => x.n));
      writeNews(this.#p, this.#o.callId, fresh);
      this.#live.tell(this.#o.callId);
      this.#do(() => {
        for (const x of fresh) this.#one(x);
      });
    }
  }

  #one(x: LineNews): void {
    switch (x.is) {
      case 'heard':
        if (x.who === 'them') this.#hear(x.broken === true ? UNHEARD : x.text, x.whole, x.early === true);
        return;
      case 'begins':
        this.#isBegun = true;
        // The owner reads along from the first word on.
        if (this.#speaking?.key === FIRST) this.#write(FIRST, 'bot', this.#o.opening, 'hearing');
        return;
      case 'spoken':
        this.#isBegun = true;
        this.#wasHeard(x.key, x.cut);
        if (this.#speaking?.key === x.key) this.#spoken(x.key, x.cut);
        return;
      case 'music':
        this.#waits = x.on;
        this.#set({ waits: x.on });
        if (x.on) this.#clear('silence', 'filler');
        else this.#quiet();
        return;
      case 'tone':
        this.#voicemail = this.#voicemail === 'left' ? 'left' : 'greets';
        return this.#leaveMessage();
      case 'owner_connected':
        this.#ownerFrom ??= x.at;
        return;
      case 'owner': {
        if (x.on) {
          this.#ownerFrom ??= x.at;
          return this.#phoneIsOn();
        }
        const connected = this.#ownerFrom !== null;
        this.#phoneLeft(x.at);
        if (this.#mode === 'bot') {
          if (connected || this.#rings === 0) this.#notAnswered('Your telephone was not answered');
        } else if (this.#app === null) this.#botGoesOn(true);
        else this.#set({ by: 'app' });
        return;
      }
    }
  }

  #hear(text: string, isWhole: boolean, isEarly: boolean): void {
    this.#clear('silence', 'filler');
    if (this.#waits && isWhole) {
      this.#waits = false;
      this.#set({ waits: false });
    }
    if (isWhole && hears.wantsNoCalls(text)) this.#end.wantsNoCalls = true;
    if (this.#mode === 'owner') return;
    if (isWhole && text !== UNHEARD) {
      this.#last = text;
      if (this.#needs === 'urgent') this.#isUrgent(text);
    }
    if (this.#o.way === 'out' && isWhole && hears.isFull(text)) return this.#isFull();
    if (this.#isEnding) return;
    if (this.#o.way === 'out' && isWhole && !this.#end.wantsNoCalls && this.#isElsewhere(text)) return;
    if (isWhole && hears.isVoicemail(text) && this.#o.way === 'out') return this.#isMachine();
    if (this.#voicemail !== 'no') return;
    if (hears.isNod(text) && this.#speaking !== null) return;
    const isMenu = this.#o.way === 'out' && isWhole && hears.isMenu(text);
    if ((!this.#isBegun || isEarly) && !hears.asksOutright(text) && !this.#end.wantsNoCalls && !isMenu) {
      if (isWhole) this.#patience = hears.asksToWait(text);
      return;
    }
    // They speak, so the bot is silent, and what it was about to say is out of date.
    if (this.#speaking !== null) this.#hush();
    this.#thinking?.abort();
    this.#thinking = null;
    if (!isWhole) return;
    this.#turn += 1;
    if (text !== UNHEARD) this.#heard.push(text);
    this.#heardMenu = isMenu;
    if (isMenu && !this.#hasTalked) this.#owesFirst = true;
    this.#patience = hears.asksToWait(text);
    this.#hasTalked ||= !isMenu && !this.#patience;
    if (this.#end.wantsNoCalls) return this.#say(words.NO_MORE_CALLS, { ends: true });
    if (text === UNHEARD) return this.#notHeard();
    this.#unheard = 0;
    if (hears.asksOutright(text)) return this.#need('who');
    if (this.#o.way === 'in' && hears.isUrgent(text)) return this.#need('urgent');
    if (hears.wantsOwner(text, this.#o.name)) return this.#need('asked');
    if (this.#needs !== null) {
      // They wait for the owner already, and hear that once more when they ask.
      if (text.includes('?')) this.#say(words.HOLD);
      return;
    }
    if (this.#owesFirst && !isMenu) {
      // Whoever the menu has led to is not there yet.
      if (this.#patience) return this.#quiet();
      this.#owesFirst = false;
      this.#owesNotes = false;
      return this.#say(this.#o.opening);
    }
    this.#think();
  }

  /** Nobody could write down what they said. After the third time there is nobody to talk with. */
  #notHeard(): void {
    if (this.#needs !== null) return;
    this.#unheard += 1;
    if (this.#unheard < 3) return this.#say(words.NOT_HEARD);
    this.#settle([], ['What they said could not be understood any more.']);
    this.#passes();
  }
  #hush(): void {
    const { key } = this.#speaking ?? { key: '' };
    this.#isBegun = true;
    if (key === FIRST) this.#owesNotes = true;
    const sets = this.#sets.get(key);
    if (sets?.again !== undefined) {
      this.#untold = { says: sets.again, sets };
      // The line may still say that it was heard to its end.
      this.#sets.set(key, { agreed: sets.agreed, doubts: sets.doubts });
    }
    this.#speaking = null;
    this.#clear('spoken');
    this.#send(() => this.#phone.line.hush(this.#o.serviceId));
  }
  /** `isSure`: the line has said that it was heard, or that it was not. */
  #spoken(key: string, isCut: boolean, isSure = true): void {
    const ends = this.#speaking?.ends === true;
    this.#speaking = null;
    this.#clear('spoken');
    if (key === FIRST && isCut) this.#owesNotes = true;
    if (ends && this.#voicemail === 'left' && this.#end.message !== 'full')
      this.#end.message = !isSure ? 'unsure' : isCut ? 'none' : 'left';
    if (ends) return this.#o.hangUp();
    this.#quiet();
  }

  /** After the last word of the bot, or after music: they are to speak now. */
  #quiet(): void {
    const isTheirs =
      this.#mode === 'bot' && this.#speaking === null && this.#thinking === null && this.#needs === null;
    if (!isTheirs || this.#waits || this.#isEnding || this.#voicemail !== 'no') return;
    this.#timer('silence', this.#patience ? PATIENCE_MS : SILENCE_MS, () => {
      if (this.#speaking !== null || this.#mode === 'owner' || this.#needs !== null) return;
      this.#asksStill += 1;
      if (this.#asksStill > 1) this.#say(words.GOODBYE, { ends: true });
      else this.#say(words.STILL_THERE);
    });
  }

  // -- A machine takes messages

  /** It takes no message, so none is spoken into it. */
  #isFull(): void {
    this.#end.isMachine = true;
    this.#end.message = 'full';
    this.#voicemail = 'left';
    this.#endsNow();
  }
  /** Nothing more is said, and it is hung up. */
  #endsNow(): void {
    if (this.#speaking !== null) this.#hush();
    this.#thinking?.abort();
    this.#thinking = null;
    this.#clear('tone', 'silence', 'filler', 'needs');
    this.#isEnding = true;
    this.#o.hangUp();
  }
  /** Whether it is the wrong number. Then nothing of the sheet is said any more. */
  #isElsewhere(text: string): boolean {
    if (hears.isGone(text)) {
      this.#end.isElsewhere = 'gone';
      this.#endsNow();
      return true;
    }
    if (!hears.isWrongNumber(text)) return false;
    this.#end.isElsewhere = 'wrong';
    if (this.#speaking !== null) this.#hush();
    this.#thinking?.abort();
    this.#thinking = null;
    this.#owesNotes = false;
    this.#say(words.WRONG_NUMBER, { ends: true });
    return true;
  }
  #isMachine(): void {
    this.#end.isMachine = true;
    if (this.#voicemail === 'left') return;
    this.#voicemail = 'greets';
    if (this.#speaking !== null) this.#hush();
    this.#thinking?.abort();
    this.#thinking = null;
    // Some give no tone that can be heard.
    this.#timer('tone', TONE_MS, () => this.#leaveMessage());
  }
  #leaveMessage(): void {
    if (this.#o.way !== 'out' || this.#voicemail === 'left' || this.#mode === 'owner') return;
    this.#voicemail = 'left';
    this.#end.isMachine = true;
    this.#clear('tone', 'silence');
    this.#say(`${this.#o.opening} ${words.GOODBYE}`, { ends: true });
  }
  // -- Thinking and speaking

  #think(not?: string): void {
    this.#thinking?.abort();
    const own = new AbortController();
    this.#thinking = own;
    this.#clear('silence');
    // A batch may hold several sentences. Handle every one before reading the whole text for the one reply still wanted.
    this.#do(() => {
      if (this.#thinking === own && !own.signal.aborted) this.#ask(own, not);
    });
  }
  #ask(own: AbortController, not?: string): void {
    const thought = this.#thought(not);
    if (thought === null) return;
    if (not === undefined && this.#fillers === 0)
      this.#timer('filler', FILLER_MS, () => {
        if (this.#thinking !== own || this.#speaking !== null) return;
        this.#fillers += 1;
        this.#say(words.FILLER, { goesOn: true });
      });
    const work = asked(this.#p.clock, (s) => this.#phone.voice.think(thought, s), {
      ...{ signal: AbortSignal.any([own.signal, this.#stop.signal]), ms: THINK_MS },
    });
    void work
      .then(readReply, () => null)
      .then((reply) => {
        if (own.signal.aborted) return;
        this.#do(() => {
          if (this.#thinking !== own) return;
          this.#thinking = null;
          this.#clear('filler');
          this.#keeping = this.#answer(reply, not !== undefined).catch((e: unknown) =>
            this.#p.log().error('calls.talk', e),
          );
        });
      });
  }
  #thought(not?: string): Thought | null {
    const lines = this.#p.store().readTx((r) => {
      const talk = findTalk(r, this.#o.callId);
      return talk === null ? null : linesAfter(r, talk, 0);
    });
    if (lines === null) return null;
    return {
      ...{ actionId: this.#o.callId, brief: this.#o.brief(), whispers: [...this.#whispers] },
      lines: lines.flatMap(({ who, text, state }) => {
        if (who === 'note' || text === '' || (who !== 'bot' && state !== 'said')) return [];
        if (state !== 'cut') return [{ who, text }];
        return [{ who, text: `${text} (they did not hear the rest)` }];
      }),
      ...(not === undefined ? {} : { not }),
      ...(this.#fillers > 0 ? { isLate: true as const } : {}),
    };
  }

  /** What the model wants to do, once code has read it. A second answer that may not be said ends the call in good order. */
  async #answer(reply: Reply | null, isSecond: boolean): Promise<void> {
    if (this.#mode === 'owner' || this.#isEnding) return;
    if (reply === null)
      return isSecond ? this.#giveUp() : this.#think('Your answer had not the form that is needed.');
    if (reply.flag === 'stop') {
      this.#end.wantsNoCalls = true;
      return this.#say(words.NO_MORE_CALLS, { ends: true });
    }
    if (reply.flag === 'spam' && this.#o.way === 'in') {
      this.#end.isSpam = true;
      return this.#say(words.NO_THANKS, { ends: true });
    }
    this.#o.heeds?.(reply);
    if (reply.flag === 'who' || reply.flag === 'asked' || (reply.flag === 'urgent' && this.#o.way === 'in'))
      return this.#need(reply.flag);
    const why = forbids(reply, {
      ...{ way: this.#o.way, name: this.#o.name, callback: this.#o.callback, signed: this.#o.signed },
      ...{ given: this.#o.given(), heard: this.#heard.join(' . '), stands: this.#stands },
    });
    if (why !== null) {
      this.#p.log().info('calls.not_said', { callId: this.#o.callId });
      return isSecond ? this.#giveUp(reply) : this.#think(why);
    }
    if (reply.promise !== undefined && this.#o.keep !== undefined) {
      const [n, turn] = [this.#n, this.#turn];
      const isOfSet = reply.promise.kind === 'appointment' || reply.promise.kind === 'move';
      if (isOfSet) {
        this.#asksOfSet += 1;
        this.#stands = null;
      }
      const mine = this.#asksOfSet;
      const became = await this.#o.keep(reply.promise).catch((): Became => ({
        is: 'not',
        why: 'It could not be done. Say that you will get back to them.',
      }));
      const stands = became.is === 'kept' ? became.stands : undefined;
      const says = stands?.says;
      if (stands !== undefined && says !== undefined) {
        // One that was asked for meanwhile has not been done yet.
        if (mine === this.#asksOfSet) this.#stands = stands;
        const sets = { agreed: [], doubts: [unheard(says)], again: says };
        this.#untold = { says, sets };
        this.#settle([], sets.doubts);
      }
      if (this.#stop.signal.aborted) return;
      // They have said something meanwhile, or the owner has come: these words are out of date.
      if (n !== this.#n || turn !== this.#turn) {
        // What was done stays done, and whoever thinks next has to know it.
        if (says !== undefined)
          this.#whispers.push(`Done already, and it is said for you with your next words: ${says}`);
        return;
      }
      if (became.is === 'not') return isSecond ? this.#giveUp(reply) : this.#think(became.why);
      if (says !== undefined) {
        this.#settle([], reply.left);
        return this.#say(reply.ends ? words.GOODBYE : words.ANYTHING, { ends: reply.ends });
      }
    } else this.#owes(owedIn(reply.say));
    const agreed = agreedIn(reply, this.#o.signed);
    const doubts = agreed.map((a) => unheard(a.what));
    this.#settle([], [...reply.left, ...doubts]);
    this.#open.push(...agreed.map((a, i) => ({ signed: a.signed, doubt: doubts[i] ?? '' })));
    if (reply.keys !== '') this.#press(reply.keys);
    if (reply.say !== '')
      this.#say(reply.say, {
        ends: reply.ends,
        ...(agreed.length === 0 ? {} : { sets: { agreed, doubts } }),
      });
    else if (reply.ends) this.#say(words.GOODBYE, { ends: true });
    else this.#quiet();
  }
  #giveUp(reply?: Reply): void {
    const topic = this.#heard.at(-1);
    // On an outgoing call the callback already includes their last words.
    this.#settle(
      [],
      [
        ...(reply?.left ?? []),
        ...(topic === undefined || this.#o.way === 'out' ? [] : [`They said: ${topic}`]),
      ],
    );
    this.#passes();
  }
  /** Nothing better may be said. A caller is owed what these words promise. */
  #passes(): void {
    this.#owes('call_back');
    this.#say(words.PASSES, { ends: true });
  }
  /** Written down before anybody waits for it, and once for each call. */
  #owes(kind: 'message' | 'call_back' | null, text = this.#last): string | null {
    if (kind === null) return null;
    const said = text === '' ? '' : ` They said: ${text}`;
    const what = kind === 'message' ? text : `Get back to them.${said}`;
    if (this.#o.way === 'out') {
      // The business has no incoming-call promise card. The owner sees it with the other open matters.
      if (kind === 'call_back') this.#settle([], [what]);
      return null;
    }
    return what === '' ? null : (this.#o.owes?.({ kind, what: what.slice(0, 300) }) ?? null);
  }
  /** The words of an emergency are with the owner whatever becomes of the call. */
  #isUrgent(text: string): void {
    if (text !== '' && this.#urgent.at(-1) !== text) this.#urgent.push(text);
    const wants = this.#urgent.join(' ').slice(0, 400);
    this.#o.heeds?.({ flag: 'urgent', ...(wants === '' ? {} : { caller: { wants } }) });
  }
  /** The line has told of a sentence that something hangs on. Only one that was heard to its end counts. */
  #wasHeard(key: string, isCut: boolean): void {
    const sets = this.#sets.get(key);
    if (sets === undefined) return;
    this.#sets.delete(key);
    if (isCut) {
      if (sets.again !== undefined) this.#untold = { says: sets.again, sets };
      return;
    }
    if (this.#untold?.sets.doubts === sets.doubts) this.#untold = null;
    const same = this.#open.filter((x) => sets.agreed.some((a) => a.signed === x.signed));
    this.#open = this.#open.filter((x) => !same.includes(x));
    this.#settle(sets.agreed, [], [...sets.doubts, ...same.map((x) => x.doubt)]);
  }
  /** `over`: what was open and is not any more. */
  #settle(agreed: readonly CallAgreed[], left: readonly string[], over: readonly string[] = []): void {
    if (agreed.length === 0 && left.length === 0 && over.length === 0) return;
    const row = this.#row();
    if (row === null) return;
    this.#p.store().tx((t) => {
      const clean = (x: string): string => t.clean(x, row.threadId);
      const more = agreed.filter((a) => !row.agreed.some((b) => b.what === a.what));
      const isOver = over.map((l) => clean(l).slice(0, 300));
      const still = row.left.filter((l) => !isOver.includes(l));
      const open = left.map((l) => clean(l).slice(0, 300)).filter((l) => !still.includes(l));
      setTalk(t, this.#o.callId, {
        agreed: [...row.agreed, ...more.map((a) => ({ ...a, what: clean(a.what) }))].slice(-10),
        left: [...still, ...open].slice(-10),
      });
    });
    this.#o.changed();
  }
  /** Only for a menu that they have read out, and never more than it takes to choose from it. */
  #press(keys: string): void {
    if (!this.#heardMenu || !/^[\d*#]{1,2}$/u.test(keys)) return;
    this.#heardMenu = false;
    // Whoever it leads to may take a while.
    this.#patience = true;
    const key = this.#key();
    this.#send(
      () => this.#phone.line.press(this.#o.serviceId, { key, keys }),
      () => this.#write(key, 'note', `Could not confirm the menu key ${keys}`, 'said'),
      () => this.#write(key, 'note', `Pressed ${keys}`, 'said'),
    );
  }

  #key(): string {
    this.#n += 1;
    return `b${String(this.#p.clock.now())}-${String(this.#n)}`;
  }
  #say(text: string, o: { ends?: boolean; goesOn?: boolean; sets?: Sets } = {}): void {
    if (this.#isEnding) return;
    const key = this.#key();
    const isNotes = this.#owesNotes && o.goesOn !== true;
    if (isNotes) this.#owesNotes = false;
    const untold = o.goesOn === true ? null : this.#untold;
    if (untold !== null) this.#untold = null;
    const said = [isNotes ? words.NOTES_SAID : '', untold?.says ?? '', text].filter(Boolean).join(' ');
    if (o.sets !== undefined || untold !== null)
      this.#sets.set(key, {
        agreed: o.sets?.agreed ?? [],
        doubts: [...(untold?.sets.doubts ?? []), ...(o.sets?.doubts ?? [])],
        ...(untold === null ? {} : { again: untold.says }),
      });
    const ends = o.ends === true;
    const repeated = this.#stands !== null && claimsSet(text) ? this.#stands.says : null;
    const cut = new AbortController();
    if (untold !== null || repeated !== null)
      this.#leans.set(key, {
        ...{ on: [untold?.says, repeated].join(' '), isNotes, cut },
        rest: repeated === null ? text : ends ? words.GOODBYE : words.ANYTHING,
      });
    this.#clear('silence');
    this.#speaking = { key, ends };
    this.#isEnding = ends;
    if (o.goesOn !== true) {
      this.#heard = [];
      this.#fillers = 0;
      if (text !== words.STILL_THERE) this.#asksStill = 0;
    }
    this.#write(key, 'bot', said, 'hearing');
    this.#send(
      async (late) => {
        if (this.#void.has(key)) return this.#unsaid(key);
        const signal = AbortSignal.any([cut.signal, late]);
        const isOut = await this.#phone.line.say(this.#o.serviceId, { key, text: said }, signal);
        if (!isOut && cut.signal.aborted) this.#unsaid(key);
      },
      () =>
        this.#do(() => {
          this.#wasHeard(key, true);
          // An order whose answer is lost can have been carried out all the same.
          if (this.#speaking?.key === key) this.#spoken(key, true, false);
        }),
    );
    // The word that it was spoken can get lost. Nobody waits for that, and nobody says that it was heard.
    this.#timer('spoken', SPOKEN_MS, () => this.#speaking?.key === key && this.#spoken(key, false, false));
  }

  /** Taken back while it waited or was read out. Nobody has heard a word of it, so none stands in what was said. */
  #unsaid(key: string): void {
    this.#write(key, 'bot', '…', 'cut');
    const sets = this.#sets.get(key);
    this.#sets.delete(key);
    this.#settle([], [], sets?.doubts ?? []);
  }

  // -- The owner on the line

  /** They are wanted now: they are told, and the other side is asked to wait. */
  #need(need: CallNeed): void {
    // Whoever hangs up while they wait has said it all the same.
    if (need === 'urgent' && this.#o.way === 'in') this.#isUrgent(this.#last);
    if (this.#needs !== null) {
      this.#say(words.HOLD);
      return;
    }
    const asks = ASKED[need];
    if (asks !== null) {
      this.#asked = asks;
      this.#settle([], [asks]);
    }
    if (this.#o.way === 'in')
      this.#owed = this.#owes(need === 'urgent' ? 'message' : 'call_back') ?? this.#owed;
    this.#needs = need;
    this.#set({ needs: need, needsUntil: this.#p.clock.now() + OWNER_MS });
    this.#say(words.HOLD);
    this.#o.calls(need);
    this.#timer('needs', OWNER_MS, () => this.#nobodyCame(need));
  }
  #nobodyCame(need: CallNeed): void {
    if (this.#needs !== need || this.#mode === 'owner') return;
    this.#needs = null;
    const isRung = this.#row()?.owner === 'called';
    this.#set({ needs: null, needsUntil: null, ...(isRung ? { owner: null, by: null } : {}) });
    if (isRung) this.#send(() => this.#phone.line.letOwnerGo(this.#o.serviceId));
    if (need === 'who' || this.#o.way === 'out') return this.#passes();
    this.#whispers.push('Nobody could come to the telephone. Take the message now, and end the call kindly.');
    this.#say(need === 'urgent' ? words.URGENT_PASSES : words.NOT_THERE);
  }
  /** They can be rung once more. */
  #notAnswered(why: string): void {
    if (this.#row()?.owner !== 'called') return;
    this.#set({ owner: null, by: null });
    this.#write(this.#key(), 'note', why, 'said');
  }
  /** One voice at a time: an app in which they spoke gives way. */
  #phoneIsOn(): void {
    const app = this.#app;
    this.#app = null;
    this.#clear('app');
    this.#lost?.();
    this.#lost = null;
    if (app !== null) this.#send(() => app.speaks(false));
    this.#ownerIsOn('phone');
  }
  #ownerIsOn(by: 'app' | 'phone'): void {
    const isNew = this.#mode !== 'owner';
    this.#mode = 'owner';
    this.#n += 1;
    if (isNew) this.#hasCome();
    this.#needs = null;
    this.#isEnding = false;
    this.#thinking?.abort();
    this.#thinking = null;
    this.#clear('needs', 'silence', 'filler', 'tone');
    if (this.#speaking !== null) this.#hush();
    this.#set({ owner: 'on', by, needs: null, needsUntil: null });
    if (isNew) this.#write(this.#key(), 'note', 'You took over', 'said');
  }
  /** Nothing that was noted for them while they waited is open any more: they can say it themselves now. */
  #hasCome(): void {
    if (this.#asked !== null) this.#settle([], [], [this.#asked]);
    if (this.#owed !== null) this.#o.letGo?.(this.#owed);
    [this.#asked, this.#owed] = [null, null];
  }
  /** From here on the second line costs nothing any more. */
  #phoneLeft(at = this.#p.clock.now()): void {
    if (this.#ownerFrom === null) return;
    this.#end.ownerSeconds += Math.max(0, Math.ceil((at - this.#ownerFrom) / 1000));
    this.#ownerFrom = null;
  }
  #botGoesOn(isLost: boolean): void {
    if (this.#mode !== 'owner') return;
    this.#mode = 'bot';
    this.#clear('app');
    this.#phoneLeft();
    // Before the bot says a word, nobody else is heard in its place.
    const app = this.#app;
    this.#app = null;
    this.#lost?.();
    this.#lost = null;
    if (app !== null) this.#send(() => app.speaks(false));
    this.#set({ owner: null, by: null });
    this.#write(
      this.#key(),
      'note',
      isLost ? 'Your line was lost, and Xinu Bot went on' : 'You gave it back',
      'said',
    );
    this.#whispers.push(
      isLost
        ? 'The owner has spoken with them, and their line was lost. Go on at once, with a short sentence that fits what was said last.'
        : 'The owner has spoken with them and gives the call back to you. Go on from what was said.',
    );
    if (!this.#waits) this.#think();
  }

  #isLast(): void {
    if (this.#isEnding) return;
    if (this.#mode === 'owner')
      return this.#write(this.#key(), 'note', 'The call ends in half a minute', 'said');
    if (this.#needs !== null || this.#waits) return this.#passes();
    this.#whispers.push('The time is nearly over. End the call now with one short sentence, and set "ends".');
    if (this.#speaking === null) this.#think();
  }
}

/** Writes what the line has told, each once, also after a start. */
export function writeNews(p: CallParts, callId: string, all: readonly LineNews[]): void {
  p.store().tx((t) => {
    const talk = findTalk(t, callId);
    if (talk === null) return;
    const now = p.clock.now();
    for (const x of [...all].sort((a, b) => a.n - b.n)) {
      if (x.n <= talk.cursor) continue;
      if (x.is === 'heard')
        putLine(
          t,
          callId,
          {
            key: `${x.who}:${x.key}`,
            who: x.who,
            text: x.text,
            state: x.broken === true ? 'cut' : x.whole ? 'said' : 'hearing',
            at: x.at,
          },
          now,
        );
      if (x.is === 'spoken')
        putLine(
          t,
          callId,
          { key: x.key, who: 'bot', text: x.text, state: x.cut ? 'cut' : 'said', at: x.at },
          now,
        );
      talk.cursor = x.n;
    }
    setTalk(t, callId, { cursor: talk.cursor });
  });
}
