import type { CallVoice } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import type { Clock } from '../../ports.ts';
import {
  type CallNews,
  type DialOrder,
  LineClosed,
  type LineService,
  NotTaken,
  type Phone,
  type PhoneLine,
  type PhoneVoice,
  type Ringing,
  type TakeOrder,
} from '../line.ts';
import { askFor, asksWhat } from '../voices/ask.ts';
import { Mouth, Used } from '../voices/mouth.ts';
import type { EarOrder, VoiceMaker } from '../voices/port.ts';
import { isSilent } from '../voices/port.ts';
import { AccountClosed, type Carrier, type CarrierNews, type Lent, type Meets, Refused } from './carrier.ts';
import { LineSounds } from './sounds.ts';
import { type Loans, generationOf, working } from './loans.ts';
import { Room } from './room.ts';
import type { Wire } from './wire.ts';

/** So long it rings at a business, and at the telephone of the owner. */
const RINGS_S = 45;
const OWNER_RINGS_S = 25;
/** A call nobody here knows, as after a start in the middle of one, is ended. Before that our own order may still answer. */
const STRANGE_MS = 6000;
/** A call that is over stays known for so long, so that its result can be asked for. */
const KEPT_MS = 5 * 60_000;
const RING_KEPT_MS = 60_000;
const CODE_MOST_S = 60;
/** So long a stop waits for the service to hang up. */
export const STOP_MS = 1500;

export const ASKS_OWNER = 'Your call is here. Press any key to take it over.';

export interface ExchangeParts {
  clock: Clock;
  carrier: Carrier;
  voices: readonly VoiceMaker[];
  loans: Loans;
  log: (what: string, data?: Record<string, string>) => void;
  /** The sheet of the phone service that is in force. */
  signed: () => { accountId: string; number: string } | null;
  /** The account of the newest sheet, in force or not: what still runs through it has to be ended there. */
  last: () => string | null;
  /** The account of the phone service that works, and the key with which it signs. */
  account: (accountId: string) => { publicKey: string; outside: URL } | null;
  voiceNow: () => CallVoice;
  read: <T>(fn: (r: Reader) => T) => T;
  meets: (outside: URL) => Meets;
}

type Leg = { is: 'call'; room: Room } | { is: 'owner'; room: Room } | { is: 'code'; room: Room };

/**
 * A phone service and a voice, joined to a line that calls can go through. Whatever is of one service stands behind
 * `Carrier` and `VoiceMaker`; here is what is the same for all of them.
 */
export class Exchange implements Phone {
  readonly #p: ExchangeParts;
  /** By the service's own id of each telephone. */
  readonly #legs = new Map<string, Leg>();
  readonly #byCall = new Map<
    string,
    { room: Room; id: string | null; owner: string | null; until: number }
  >();
  readonly #ringing = new Map<string, Ringing & { at: number }>();
  readonly #waiters = new Set<() => void>();
  /** What ends each call at its time, and one that nobody here knows. */
  readonly #timers = new Map<string, { cancel(): void }>();
  readonly #sounds: LineSounds;
  #n = 0;
  readonly line: PhoneLine;
  readonly voice: PhoneVoice;

  constructor(p: ExchangeParts) {
    this.#p = p;
    this.#sounds = new LineSounds(p.carrier.sound, {
      clock: p.clock,
      joins: (id, media) => {
        const leg = this.#legs.get(id);
        if (leg === undefined) return false;
        if (leg.is === 'owner') leg.room.ownerJoins(media, ASKS_OWNER);
        else leg.room.joins(media);
        return true;
      },
    });
    this.line = this.#line();
    this.voice = this.#voice();
  }

  // -- What comes in from the service

  /** Of the account that is or was signed for: only that one can say anything here. */
  #key(): string | null {
    const id = this.#p.last();
    return id === null ? null : (this.#p.account(id)?.publicKey ?? null);
  }
  /** Whether somebody is on the line now. */
  get isBusy(): boolean {
    return this.#legs.size > 0;
  }
  told({ heads, body }: { heads: Record<string, string | string[] | undefined>; body: string }): boolean {
    const key = this.#key();
    if (key === null) return false;
    const now = this.#p.clock.now();
    const news = this.#p.carrier.news({ key, heads, body, now });
    if (news !== null) this.#told(news);
    // It is asked again for whatever is not understood, so what is signed is always taken.
    return news !== null || this.#p.carrier.isTheirs({ key, heads, url: body, now });
  }
  mayEnter({ heads, url }: { heads: Record<string, string | string[] | undefined>; url: string }): boolean {
    const key = this.#key();
    return key !== null && this.#p.carrier.isTheirs({ key, heads, url, now: this.#p.clock.now() });
  }
  enters(wire: Wire): void {
    this.#sounds.enters(wire);
  }

  #told(news: CarrierNews): void {
    const leg = this.#legs.get(news.call);
    switch (news.is) {
      case 'rings':
        if (news.to !== this.#p.signed()?.number || this.#ringing.has(news.call)) return;
        this.#ringing.set(news.call, { id: news.call, number: news.from, at: this.#p.clock.now() });
        return this.#wake();
      case 'answered':
        if (leg === undefined) return this.#strange(news.call);
        if (leg.is !== 'owner') leg.room.answered();
        return;
      case 'tone':
        if (leg?.is === 'call') leg.room.tone();
        return;
      case 'over':
        this.#ringing.delete(news.call);
        this.#timer(news.call, null);
        if (leg === undefined) return;
        this.#legs.delete(news.call);
        this.#sounds.ends(news.call);
        if (leg.is === 'owner') return leg.room.ownerLeaves();
        // A code is read out and nothing more: nobody is asked what came of that, and the voice hears it once.
        return leg.room.end(news.how, leg.is === 'code' ? null : asksWhat);
    }
  }
  /** Somebody would be on the line with nobody. */
  #strange(id: string): void {
    this.#timer(id, STRANGE_MS, () => {
      if (this.#legs.has(id)) return;
      this.#p.log('strange_call');
      void this.#hangUp(id).catch(() => this.#p.log('not_hung_up'));
    });
  }
  /** One for each telephone. Null: none any more. */
  #timer(id: string, ms: number | null, fn: () => void = () => undefined): void {
    this.#timers.get(id)?.cancel();
    this.#timers.delete(id);
    if (ms === null) return;
    const timer = this.#p.clock.setTimer(ms, () => {
      this.#timers.delete(id);
      fn();
    });
    this.#timers.set(id, timer);
  }
  /**
   * This process ends. Whoever is on the line would hear nothing any more, so the service is asked to hang up; when that
   * fails, the next start asks after each call.
   */
  async stop(): Promise<void> {
    for (const id of [...this.#timers.keys()]) this.#timer(id, null);
    const all = [...this.#legs];
    for (const [, leg] of all) leg.room.end('failed', null);
    this.#sounds.stop();
    const late = new AbortController();
    const time = this.#p.clock.setTimer(STOP_MS, () => late.abort());
    const gone = Promise.withResolvers<void>();
    late.signal.addEventListener('abort', () => gone.resolve(), { once: true });
    await Promise.race([Promise.allSettled(all.map(([id]) => this.#hangUp(id))), gone.promise]);
    time.cancel();
    this.#legs.clear();
  }
  #wake(): void {
    for (const go of [...this.#waiters]) go();
  }
  #sweep(): void {
    const now = this.#p.clock.now();
    for (const [id, c] of this.#byCall) if (c.room.isOver && c.until < now) this.#byCall.delete(id);
    for (const [id, r] of this.#ringing) if (now - r.at > RING_KEPT_MS) this.#ringing.delete(id);
  }

  // -- The parts of a call

  #mustBeSigned(): { accountId: string; number: string } {
    const signed = this.#p.signed();
    if (signed === null) throw new NotTaken('no phone service is signed for');
    return signed;
  }
  #meets(accountId: string): Meets {
    const account = this.#p.account(accountId);
    if (account === null) throw new NotTaken('the phone service is not connected');
    return this.#p.meets(account.outside);
  }
  #lend<T>(work: (l: Lent) => Promise<T>): Promise<T> {
    const id = this.#p.last();
    if (id === null) return Promise.reject(new NotTaken('no phone service was signed for'));
    return this.#p.loans.lend(id, work).catch(inOurWords);
  }
  #maker(): { maker: VoiceMaker; accountId: string } {
    const now = this.#p.voiceNow();
    const maker = this.#p.voices.find((v) => v.id === now);
    const account = maker === undefined ? undefined : this.#p.read((r) => working(r, serviceOf(maker.id))[0]);
    if (maker === undefined || account === undefined) throw new NotTaken('the voice has no key');
    return { maker, accountId: account.id };
  }
  /** `mostSeconds`: the service ends it by itself then where it can, and here it is ended in any case. */
  async #room(o: { callId: string; first: string; greets: boolean; mostSeconds: number }): Promise<Room> {
    this.#sweep();
    const { maker, accountId } = this.#maker();
    const loan = await this.#p.loans.open(accountId);
    const used = new Used();
    const { clock } = this.#p;
    const mouth = new Mouth({ clock, opens: () => maker.opens(loan, (u) => used.add(u)) });
    const room = new Room(
      {
        ...{ clock, mouth, used, log: (what) => this.#p.log(what), ends: () => loan.end() },
        ear: (e: EarOrder) => maker.listens(loan, e, (u) => used.add(u)),
      },
      { callId: o.callId, first: o.first, greets: o.greets, names: [] },
    );
    this.#byCall.set(o.callId, {
      ...{ room, id: null, owner: null },
      until: clock.now() + o.mostSeconds * 1000 + KEPT_MS,
    });
    return room;
  }
  #known(id: string): { room: Room; call: { id: string | null; owner: string | null } } {
    const leg = this.#legs.get(id);
    const room = leg?.room;
    const call = room === undefined ? undefined : this.#byCall.get(room.callId);
    if (room === undefined || call === undefined || room.isOver)
      throw new Error('there is no such call here');
    return { room, call };
  }
  /** Also of a call that is over. */
  #roomBy(id: string): Room | null {
    for (const c of this.#byCall.values()) if (c.id === id) return c.room;
    return null;
  }
  #hangUp(id: string): Promise<void> {
    return this.#lend((l) => this.#p.carrier.hangUp(l, id));
  }
  /** At the time that was signed it is over, whatever anybody else does. */
  #endsAt(id: string, seconds: number): void {
    this.#timer(id, (seconds + 2) * 1000, () => {
      const leg = this.#legs.get(id);
      if (leg === undefined) return;
      if (leg.is === 'call') leg.room.atLimit();
      void this.#hangUp(id).catch(() => this.#p.log('not_hung_up'));
    });
  }
  #order(): string {
    this.#n += 1;
    return `${String(this.#p.clock.now())}-${String(this.#n)}`;
  }

  // -- The line, as calls know it

  #line(): PhoneLine {
    const { carrier, loans } = this.#p;
    return {
      accounts: (r) =>
        working(r, carrier.id).map((a) => ({ accountId: a.id, label: a.label || carrier.name })),
      service: async (signal, accountId) => {
        const signed = this.#p.signed();
        const id = accountId ?? signed?.accountId ?? '';
        const generation = this.#p.read((r) => {
          const a = working(r, carrier.id).find((x) => x.id === id);
          return a === undefined ? null : generationOf(a);
        });
        if (generation === null) throw new Error('the phone service is not connected');
        const { numbers } = await loans.lend(id, (l) => carrier.facts(l), signal).catch(inOurWords);
        const facts: LineService = {
          ...{ accountId: id, generation, provider: carrier.id, model: carrier.model },
          // Each minute has one price, so the time is a limit for the money too.
          ...{ keepsTime: carrier.keepsTime, keepsPrice: carrier.keepsTime, recording: 'off' },
          ...{ handsOver: true, answers: true, rules: carrier.rules, numbers },
        };
        return facts;
      },
      lookUp: (number, signal) =>
        loans
          .lend(this.#mustBeSigned().accountId, (l) => carrier.lookUp(l, number), signal)
          .catch(inOurWords),
      dial: (order) => this.#dial(order),
      ended: (id) => this.#ended(id),
      ofAction: async (actionId) => {
        const id = this.#byCall.get(actionId)?.id ?? (await this.#lend((l) => carrier.find(l, actionId)));
        return id === null ? 'none' : { id };
      },
      hangUp: async (id, { isStop } = { isStop: false }) => {
        await this.#hangUp(id);
        if (isStop) this.#legs.get(id)?.room.end('done', null);
        // The word of the service comes too, and may take a while or never come.
        this.#told({ call: id, is: 'over', how: 'done' });
      },
      news: async (id, after, signal) => (await this.#roomBy(id)?.news(after, signal)) ?? [],
      say: async (id, words) => this.#known(id).room.say(words),
      hush: (id) => Promise.try(() => this.#known(id).room.hush()),
      press: async (id, { key, keys }) => {
        this.#known(id);
        await this.#lend((l) => carrier.press(l, id, { command: key, keys }));
      },
      ringOwner: (id, number) => this.#ringOwner(id, number),
      letOwnerGo: async (id) => {
        const { room, call } = this.#known(id);
        const { owner } = call;
        call.owner = null;
        room.ownerLeaves();
        if (owner !== null) await this.#hangUp(owner);
      },
      sound: (id) => Promise.try(() => this.#known(id).room.sound()),
      ringing: (signal) => this.#rings(signal),
      take: (id, order) => this.#take(id, order),
      sendCode: (o) => this.#sendCode(o),
    };
  }

  async #dial(o: DialOrder): Promise<{ id: string }> {
    const { number: from, accountId } = this.#mustBeSigned();
    const meets = this.#meets(accountId);
    const room = await this.#room({
      ...{ callId: o.actionId, first: o.opening, greets: true, mostSeconds: o.mostSeconds },
    }).catch((e: unknown) => {
      throw new NotTaken(e instanceof Error ? e.message : 'the voice does not answer');
    });
    // Nobody is rung before the voice has read out the first sentences: else somebody would listen to silence.
    try {
      await room.reads(o.opening);
    } catch {
      room.end('failed', asksWhat);
      throw new NotTaken('the voice could not read the opening');
    }
    try {
      const order = { to: o.number, from, command: o.actionId, meets, hearsTone: true };
      const id = await this.#lend((l) =>
        this.#p.carrier.dial(l, { ...order, mostSeconds: o.mostSeconds, ringSeconds: RINGS_S }),
      ).then(
        (dialled) => dialled.id,
        async (e: unknown) => {
          if (e instanceof NotTaken || e instanceof LineClosed) throw e;
          // Its answer was lost. When the call is there it goes on, as nobody has noticed anything.
          const found = await this.#lend((l) => this.#p.carrier.find(l, o.actionId)).catch(() => null);
          if (found === null) throw e;
          return found;
        },
      );
      this.#legs.set(id, { is: 'call', room });
      const call = this.#byCall.get(o.actionId);
      if (call !== undefined) call.id = id;
      this.#endsAt(id, o.mostSeconds + RINGS_S);
      this.#sounds.waitsFor(id);
      return { id };
    } catch (e) {
      room.end('failed', asksWhat);
      throw e;
    }
  }
  async #ended(id: string): Promise<CallNews> {
    const room = this.#roomBy(id);
    if (room !== null) {
      const now = room.state();
      return 'how' in now ? { is: 'over', ...now } : { is: 'under_way', connected: now.connected };
    }
    // Another process has begun it. Nothing here can speak in it, so whoever asks ends it, and nobody knows if it only rings.
    const isAlive = await this.#lend((l) => this.#p.carrier.isAlive(l, id));
    return isAlive ? { is: 'under_way', connected: false } : { is: 'not_known' };
  }

  async #ringOwner(id: string, number: string): Promise<void> {
    const { room, call } = this.#known(id);
    if (call.owner !== null) return;
    const { number: from, accountId } = this.#mustBeSigned();
    const meets = this.#meets(accountId);
    const command = `${room.callId}-owner-${this.#order()}`;
    const left = Math.max(
      30,
      Math.ceil(((this.#byCall.get(room.callId)?.until ?? 0) - KEPT_MS - this.#p.clock.now()) / 1000),
    );
    const { id: owner } = await this.#lend((l) =>
      this.#p.carrier.dial(l, {
        ...{ to: number, from, command, meets, hearsTone: false },
        ...{ mostSeconds: left, ringSeconds: OWNER_RINGS_S },
      }),
    );
    this.#legs.set(owner, { is: 'owner', room });
    this.#endsAt(owner, left + OWNER_RINGS_S);
    // It was over before they were rung.
    if (room.isOver) return void this.#hangUp(owner).catch(() => this.#p.log('not_hung_up'));
    call.owner = owner;
    this.#sounds.waitsFor(owner);
  }

  async #rings(signal: AbortSignal): Promise<Ringing[]> {
    this.#sweep();
    if (this.#ringing.size === 0)
      await new Promise<void>((resolve) => {
        const go = (): void => {
          this.#waiters.delete(go);
          resolve();
        };
        this.#waiters.add(go);
        signal.addEventListener('abort', go, { once: true });
        if (signal.aborted) go();
      });
    return [...this.#ringing.values()].map(({ id, number }) => ({ id, number }));
  }
  async #take(id: string, o: TakeOrder): Promise<'taken' | 'gone'> {
    if (!this.#ringing.delete(id)) return 'gone';
    const meets = this.#meets(this.#mustBeSigned().accountId);
    const room = await this.#room({
      ...{ callId: o.actionId, first: o.greeting, greets: false, mostSeconds: o.mostSeconds },
    });
    const gone = (): 'gone' => {
      this.#legs.delete(id);
      room.end('failed', asksWhat);
      return 'gone';
    };
    // It rings on until the greeting is there. Without a voice nobody is answered.
    const isReady = await room.reads(o.greeting).then(
      () => true,
      () => false,
    );
    if (!isReady) return gone();
    this.#legs.set(id, { is: 'call', room });
    const call = this.#byCall.get(o.actionId);
    if (call !== undefined) call.id = id;
    const isTaken = await this.#lend((l) => this.#p.carrier.answer(l, id, { command: o.actionId, meets }));
    if (!isTaken) return gone();
    this.#endsAt(id, o.mostSeconds);
    this.#sounds.waitsFor(id);
    return 'taken';
  }

  /** Rings the number and reads the code out twice. Whoever holds that telephone hears it, and that is the proof. */
  async #sendCode({ number, code }: { number: string; code: string }): Promise<void> {
    const { number: from, accountId } = this.#mustBeSigned();
    const meets = this.#meets(accountId);
    const digits = [...code].join(', ');
    const text = `Your code for Xinu Bot is: ${digits}. Once more: ${digits}. Goodbye.`;
    const callId = `code-${this.#order()}`;
    const room = await this.#room({ callId, first: text, greets: true, mostSeconds: CODE_MOST_S });
    try {
      await room.reads(text);
      const { id } = await this.#lend((l) =>
        this.#p.carrier.dial(l, {
          ...{ to: number, from, command: callId, meets, hearsTone: false },
          ...{ mostSeconds: CODE_MOST_S, ringSeconds: OWNER_RINGS_S },
        }),
      );
      this.#legs.set(id, { is: 'code', room });
      this.#endsAt(id, CODE_MOST_S + OWNER_RINGS_S);
      this.#sounds.waitsFor(id);
      void this.#afterCode(id, room);
    } catch (e) {
      room.end('failed', null);
      throw e;
    }
  }
  /** Hangs up once it was read out. */
  async #afterCode(id: string, room: Room): Promise<void> {
    const never = new AbortController().signal;
    let after = 0;
    while (!room.isOver) {
      const all = await room.news(after, never);
      after = Math.max(after, ...all.map((x) => x.n));
      if (!all.some((x) => x.is === 'spoken')) continue;
      await this.#hangUp(id).catch(() => this.#p.log('not_hung_up'));
      return;
    }
  }

  // -- The voice, as calls know it

  #voice(): PhoneVoice {
    return {
      ready: (r) => this.#p.voices.filter((v) => working(r, serviceOf(v.id)).length > 0).map((v) => v.id),
      service: () => {
        const { maker } = this.#maker();
        // Nothing here asks any of them to keep a sound, and what they keep by themselves stands beside the key.
        return Promise.resolve({ provider: maker.provider, model: maker.model, recording: 'off' as const });
      },
      most: (seconds) => this.#maker().maker.most(seconds),
      used: async (actionId) => (await this.#byCall.get(actionId)?.room.used()) ?? [],
      think: async (t, signal) => {
        const room = this.#byCall.get(t.actionId)?.room;
        if (room === undefined || room.isOver) throw new Error('there is no such call here');
        const spoken = await room.thinks(askFor(t), signal);
        const say = isSilent(spoken.more) ? '' : spoken.words;
        if (say !== '') room.hold(spoken);
        return { ...spoken.more, say };
      },
      note: async (actionId) => (await this.#byCall.get(actionId)?.room.note()) ?? null,
    };
  }
}
/** The connection under which the key of a voice stands. */
export const serviceOf = (voice: CallVoice): string => `call_voice_${voice}`;

/** What the parts of a line throw, as calls know it. */
function inOurWords(e: unknown): never {
  if (e instanceof AccountClosed) throw new LineClosed(e.message);
  if (e instanceof Refused) throw new NotTaken(e.message);
  throw e;
}
