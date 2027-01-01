import type { CallVoice } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { pause } from '../../clock.ts';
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
import {
  AccountClosed,
  type Carrier,
  type CarrierNews,
  type DialTo,
  type Lent,
  type Meets,
  Refused,
} from './carrier.ts';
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
/** The service is asked again to hang up after this long, then after twice as long, and so on up to a minute, for a day. */
const AGAIN_MS = 5000;
const MOST_AGAIN_MS = 60_000;
const MOST_TRIES = 1450;
/** After a lost answer the service is asked so often for the call that it may have begun. */
const SEARCH_MS = 1000;
const SEARCHES = 20;
/** So long a stop waits for the service to hang up. */
export const STOP_MS = 1500;

export const ASKS_OWNER = 'Your call is here. Press any key to take it over.';

export interface ExchangeParts {
  clock: Clock;
  carrier: Carrier;
  voices: readonly VoiceMaker[];
  loans: Pick<Loans, 'lend' | 'open'>;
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

type Leg =
  { is: 'call'; room: Room; endsAt?: number } | { is: 'owner'; room: Room } | { is: 'code'; room: Room };
/** One call, by our own id of it. */
interface Known {
  room: Room;
  /** The service's own id, once it has said it. */
  id: string | null;
  /** The telephone of the owner that belongs to it now. Its id is null while the service has not said it. */
  owner: { id: string | null } | null;
  until: number;
}

/**
 * A phone service and a voice, joined to a line that calls can go through. Whatever is of one service stands behind
 * `Carrier` and `VoiceMaker`; here is what is the same for all of them.
 */
export class Exchange implements Phone {
  readonly #p: ExchangeParts;
  /** By the service's own id of each telephone. */
  readonly #legs = new Map<string, Leg>();
  readonly #byCall = new Map<string, Known>();
  /** What was told of a call before the service had given us its name. */
  readonly #before = new Map<string, { news: CarrierNews; at: number }>();
  readonly #ringing = new Map<string, Ringing & { at: number }>();
  readonly #waiters = new Set<() => void>();
  /** What ends each call at its time, and one that nobody here knows. */
  readonly #timers = new Map<string, { cancel(): void }>();
  /** Those who look for a call whose name was lost. */
  readonly #searches = new Set<AbortController>();
  readonly #sounds: LineSounds;
  #n = 0;
  #isStopped = false;
  readonly line: PhoneLine;
  readonly voice: PhoneVoice;

  constructor(p: ExchangeParts) {
    this.#p = p;
    this.#sounds = new LineSounds(p.carrier.sound, {
      clock: p.clock,
      joins: (id, media) => {
        const leg = this.#legs.get(id);
        if (leg === undefined) return false;
        if (leg.is !== 'owner')
          leg.room.joins(media, () => {
            // A stopped stream need not end an incoming call at the carrier.
            if (
              leg.is === 'call' &&
              leg.endsAt !== undefined &&
              this.#legs.get(id) === leg &&
              !this.#isStopped
            )
              this.#hangsUp(id);
          });
        // One that was let go is being hung up, and nobody hears it any more.
        else if (this.#byCall.get(leg.room.callId)?.owner?.id === id)
          leg.room.ownerJoins(media, ASKS_OWNER, () => {
            if (this.#legs.get(id) === leg && this.#byCall.get(leg.room.callId)?.owner?.id === id)
              this.#ownerGoes(leg.room);
          });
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
        if (leg === undefined) {
          this.#before.set(news.call, { news, at: this.#p.clock.now() });
          return this.#strange(news.call);
        }
        if (leg.is !== 'owner') leg.room.answered();
        else if (this.#byCall.get(leg.room.callId)?.owner?.id === news.call) leg.room.ownerConnected();
        return;
      case 'tone':
        if (leg?.is === 'call') leg.room.tone();
        return;
      case 'over':
        this.#ringing.delete(news.call);
        this.#timer(news.call, null);
        if (leg === undefined) return void this.#before.set(news.call, { news, at: this.#p.clock.now() });
        this.#legs.delete(news.call);
        this.#sounds.ends(news.call);
        if (leg.is === 'owner') {
          const call = this.#byCall.get(leg.room.callId);
          // One that was let go before says nothing of the one that rings now.
          if (call?.owner?.id !== news.call) return;
          call.owner = null;
          return leg.room.ownerGone();
        }
        this.#ownerGoes(leg.room);
        // A code is read out and nothing more: nobody is asked what came of that, and the voice hears it once.
        return leg.room.end(news.how, leg.is === 'code' ? null : asksWhat);
    }
  }
  /** Somebody would be on the line with nobody. */
  #strange(id: string): void {
    for (const s of this.#searches) s.abort();
    this.#timer(id, STRANGE_MS, () => {
      if (this.#legs.has(id)) return;
      this.#p.log('strange_call');
      this.#hangsUp(id);
    });
  }
  /** The service has said the name of a call. What it told of it before counts too. */
  #joined(id: string, leg: Leg, seconds: number): void {
    this.#legs.set(id, leg);
    const endsAt = leg.is === 'call' ? leg.endsAt : undefined;
    const ms = endsAt === undefined ? (seconds + 2) * 1000 : Math.max(0, endsAt - this.#p.clock.now());
    this.#timer(id, ms, () => {
      if (this.#legs.get(id) !== leg) return;
      if (leg.is === 'call') leg.room.atLimit();
      this.#hangsUp(id);
    });
    this.#sounds.waitsFor(id);
    const early = this.#before.get(id);
    this.#before.delete(id);
    if (early !== undefined) this.#told(early.news);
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
    this.#isStopped = true;
    for (const s of this.#searches) s.abort();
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
    for (const all of [this.#ringing, this.#before])
      for (const [id, x] of all) if (now - x.at > RING_KEPT_MS) all.delete(id);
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
  #known(id: string): { room: Room; call: Known } {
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
  /** Acknowledging a hangup is not confirmation of the end of an incoming call. */
  async #close(id: string, isStop = false): Promise<void> {
    const leg = this.#legs.get(id);
    await this.#hangUp(id);
    if (this.#legs.get(id) !== leg) return;
    if (leg === undefined || (leg.is === 'call' && leg.endsAt !== undefined)) {
      const alive = await this.#lend((l) => this.#p.carrier.isAlive(l, id));
      if (this.#legs.get(id) !== leg) return;
      if (alive) throw new Error('the call is still running');
    }
    if (isStop) leg?.room.end('done', null);
    this.#told({ call: id, is: 'over', how: 'done' });
  }
  #hangsUp(id: string, n = 0): void {
    const leg = this.#legs.get(id);
    const incoming = leg?.is === 'call' && leg.endsAt !== undefined;
    void this.#close(id).catch((e: unknown) => {
      if (this.#isStopped || this.#legs.get(id) !== leg) return;
      this.#p.log('not_hung_up');
      if (!incoming && (e instanceof LineClosed || n >= MOST_TRIES)) return;
      const ms = Math.min(AGAIN_MS * 2 ** Math.min(n, 10), MOST_AGAIN_MS);
      this.#timer(id, ms, () => this.#hangsUp(id, n + 1));
    });
  }
  /** Their telephone never outlives what it was rung for. */
  #ownerGoes(room: Room): void {
    const call = this.#byCall.get(room.callId);
    const owner = call?.owner ?? null;
    if (call === undefined || owner === null) return;
    call.owner = null;
    room.ownerGone();
    // One that has no name yet is hung up as soon as it has one.
    if (owner.id !== null) this.#hangsUp(owner.id);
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
        const call = this.#byCall.get(actionId);
        const id = call?.id ?? (await this.#lend((l) => carrier.find(l, actionId)));
        if (id === null) return 'none';
        return call?.id === id && !call.room.isOver ? { id } : { id, isDeaf: true };
      },
      hangUp: (id, { isStop } = { isStop: false }) =>
        // After a restart there is no room. The next status read has to confirm the end.
        this.#legs.has(id) ? this.#close(id, isStop) : this.#hangUp(id),
      news: async (id, after, signal) => (await this.#roomBy(id)?.news(after, signal)) ?? [],
      say: async (id, words, signal) => this.#known(id).room.say(words, signal),
      hush: (id) => Promise.try(() => this.#known(id).room.hush()),
      press: async (id, { key, keys }) => {
        this.#known(id);
        await this.#lend((l) => carrier.press(l, id, { command: key, keys }));
      },
      ringOwner: (id, number) => this.#ringOwner(id, number),
      letOwnerGo: (id) => {
        this.#ownerGoes(this.#known(id).room);
        return Promise.resolve();
      },
      forget: (actionId) => Promise.try(() => this.#byCall.get(actionId)?.room.forget()),
      sound: (id) => Promise.try(() => this.#known(id).room.sound()),
      ringing: (signal) => this.#rings(signal),
      take: (id, order) => this.#take(id, order),
      sendCode: (o) => this.#sendCode(o),
    };
  }

  /**
   * The service's name of the call that it has begun for this order. When its answer was lost the service is asked for the
   * call: once it is there it goes on, as nobody has noticed anything. Throws when nobody can say that there is one.
   * `isWanted`: asked with the key in hand, so that nothing is waited for between its answer and the order.
   */
  async #dialled(
    o: DialTo & { from: string; meets: Meets },
    isWanted: () => boolean = () => true,
  ): Promise<string> {
    try {
      const { id } = await this.#lend(async (l) => {
        if (!isWanted()) throw new NotTaken('nobody wants this call any more');
        return this.#p.carrier.dial(l, o);
      });
      return id;
    } catch (e) {
      if (e instanceof NotTaken || e instanceof LineClosed) throw e;
      for (let n = 0; n < SEARCHES && !this.#isStopped; n += 1) {
        // Somebody whom nobody knows has answered: that can be this one, so it is asked for at once.
        const wakes = new AbortController();
        this.#searches.add(wakes);
        const found = await this.#lend((l) => this.#p.carrier.find(l, o.command)).catch(() => null);
        if (found === null) await pause(this.#p.clock, SEARCH_MS, wakes.signal);
        this.#searches.delete(wakes);
        if (found !== null) return found;
      }
      throw e;
    }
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
      const times = { mostSeconds: o.mostSeconds, ringSeconds: RINGS_S };
      const isWanted = (): boolean => {
        const now = this.#p.signed();
        return now?.accountId === accountId && now.number === from && o.isWanted();
      };
      const id = await this.#dialled({ ...order, ...times }, isWanted);
      const call = this.#byCall.get(o.actionId);
      if (call !== undefined) call.id = id;
      this.#joined(id, { is: 'call', room }, o.mostSeconds + RINGS_S);
      return { id };
    } catch (e) {
      room.end('failed', asksWhat);
      throw e;
    }
  }
  async #ended(id: string): Promise<CallNews> {
    const room = this.#roomBy(id);
    if (room !== null) {
      const leg = this.#legs.get(id);
      if (leg?.is === 'call' && leg.endsAt !== undefined) {
        // A missed event, including across a carrier outage, must not strand the call.
        const alive = await this.#lend((l) => this.#p.carrier.isAlive(l, id));
        if (!alive && this.#legs.get(id) === leg) this.#told({ call: id, is: 'over', how: 'done' });
      }
      const now = room.state();
      return 'how' in now ? { is: 'over', ...now } : { is: 'under_way', connected: now.connected };
    }
    if (this.#before.get(id)?.news.is === 'over') return { is: 'not_known' };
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
    const left = Math.max(30, Math.ceil((call.until - KEPT_MS - this.#p.clock.now()) / 1000));
    // One telephone at a time, also while the service has not answered yet.
    const mine: NonNullable<Known['owner']> = { id: null };
    call.owner = mine;
    let owner: string;
    try {
      owner = await this.#dialled({
        ...{ to: number, from, command, meets, hearsTone: false },
        ...{ mostSeconds: left, ringSeconds: OWNER_RINGS_S },
      });
    } catch (e) {
      if (call.owner === mine) call.owner = null;
      throw e;
    }
    mine.id = owner;
    const isLate = call.owner !== mine || room.isOver;
    this.#joined(owner, { is: 'owner', room }, left + OWNER_RINGS_S);
    // The call was over, or they were let go, before this telephone had a name.
    if (isLate) this.#hangsUp(owner);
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
      this.#timer(id, null);
      room.end('failed', asksWhat);
      return 'gone';
    };
    // It rings on until the greeting is there. Without a voice nobody is answered.
    const isReady = await room.reads(o.greeting).then(
      () => true,
      () => false,
    );
    if (!isReady || !o.isWanted()) return gone();
    const call = this.#byCall.get(o.actionId);
    if (call !== undefined) {
      call.id = id;
      call.until = o.endsAt + KEPT_MS;
    }
    // Its end is set before it is answered: when the word of that is lost, it is hung up at its time all the same.
    this.#joined(id, { is: 'call', room, endsAt: o.endsAt }, o.mostSeconds);
    try {
      const answers = { command: o.actionId, meets, mostSeconds: o.mostSeconds };
      const isUp = await this.#lend(
        async (l) => !room.isOver && o.isWanted() && (await this.#p.carrier.answer(l, id, answers)),
      );
      if (!isUp) return gone();
    } catch (e) {
      // Only these say that nobody was answered.
      if (e instanceof NotTaken || e instanceof LineClosed) gone();
      if (e instanceof NotTaken) return 'gone';
      throw e;
    }
    // They hung up while it was answered.
    return room.isOver ? 'gone' : 'taken';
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
      this.#joined(id, { is: 'code', room }, CODE_MOST_S + OWNER_RINGS_S);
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
      return this.#hangsUp(id);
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
