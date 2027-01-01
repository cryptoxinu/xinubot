import type { CallCard, CallCosts, CallLine, CallOutcome, CallSheet } from '@xinu/proto';
import { pause } from '../clock.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { type Reader, epochOf } from '../engine/rows.ts';
import { sameJson } from '../policy/case.ts';
import type { Tx } from '../store/index.ts';
import { provedCallback } from './callback.ts';
import { drawCard } from './card.ts';
import { chosenOf } from './choice.ts';
import { cameOf, noteOf } from './came.ts';
import {
  type Followed,
  type Over,
  type Running,
  breakOff,
  catchUp,
  follow,
  lastWords,
  leave,
  ownerEnds,
  running,
} from './follow.ts';
import { LineClosed, NotTaken, type Phone } from './line.ts';
import { type Connected, FRESH_MS, asked, closed, connected, lookAtPage, lookUpLine } from './look.ts';
import { hasSpokenSince, make, requireAllowed, whyOf } from './make.ts';
import type { Rates } from './money.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { type Spent, settleCall } from './settle.ts';
import { spentOn } from './spent.ts';
import { stopNumber } from './stops.ts';
import { findCall, move } from './store.ts';
import { briefOut } from './talk/brief.ts';
import { beginTalk, endTalk, findTalk, setTalk } from './talk/lines.ts';
import { Live } from './talk/live.ts';
import { Talk, type TalkEnd } from './talk/talk.ts';
import { type Call, type CallState, UNDER_WAY, wishOf } from './types.ts';
import { openingOf } from './sheet.ts';
import { endWanted } from './wanted.ts';

FAULT: defineFaultPoints('calls', [
  ...['call_signed', 'call_looked', 'before_call_mark', 'after_call_mark'],
  ...['after_call_dial', 'after_call_id', 'call_connected', 'before_call_end', 'after_call_end'],
]);

const DIAL_MS = 60_000;
const ASK_MS = 10_000;
/** So long it may ring, and so long the service may take to say that it is over. */
const RING_MS = 90_000;
const SLACK_MS = 60_000;
/** So often a service that has said nothing of a call is asked for it again. */
const SEARCH_MS = 2000;
/** An order may still be on its way. After this long the word of the service that no such call runs is believed. */
const NONE_MS = 30_000;
/** A fact on the sheet is another now, and code can put up the new sheet by itself. */
class Stale extends NotCallable {}

const NOTHING: Spent = { micro: 0, units: {} };
const DIALLED: readonly CallState[] = ['dialling', 'connected'];

/** The owner is wanted on the line of a call. */
export type Wanted = (callId: string, need: NonNullable<NonNullable<CallCard['live']>['needs']>) => void;

/** From a signature to the end of the call. One signature is dialled at most once, and nothing here dials again. */
export class Dialler {
  readonly #p: CallParts;
  readonly #live = new Map<string, Running>();
  readonly #stop = new AbortController();
  #isLeaving = false;
  readonly #lines: Live;
  /** The owner is wanted on the line of this call. */
  readonly #wanted: Wanted;

  constructor(p: CallParts, o: { lines: Live; wanted: Wanted }) {
    this.#p = p;
    this.#lines = o.lines;
    this.#wanted = o.wanted;
  }

  /** After the commit of a signature, or at a start for a call that had been dialled. */
  go(id: string): void {
    if (this.#live.has(id) || this.#isLeaving) return;
    const live = running();
    this.#live.set(id, live);
    live.done = this.#run(id, live)
      .catch((e: unknown) => {
        if (!this.#stop.signal.aborted) this.#p.log().error('calls.dial', e);
      })
      .finally(() => this.#live.delete(id));
  }

  /** The owner wants it to end, or everything is paused. What was not dialled yet is not dialled. */
  hangUp(id: string): void {
    const live = this.#live.get(id);
    if (live !== undefined) ownerEnds(live);
  }
  hangUpAll(): void {
    for (const live of this.#live.values()) breakOff(live, 'paused');
  }

  /** The talk of a call that runs here. */
  talk(id: string): Talk | null {
    return this.#live.get(id)?.talk ?? null;
  }

  get isBusy(): boolean {
    return this.#live.size > 0;
  }
  /** Whoever is on the line hears a goodbye, and it is hung up. What is not over by then the next start ends. */
  async stop(): Promise<void> {
    this.#isLeaving = true;
    await leave(this.#p.clock, this.#live.values());
    this.#stop.abort();
    for (const l of this.#live.values()) l.talk?.stop();
    await Promise.allSettled([...this.#live.values()].map((l) => l.done));
  }

  /** One question to the service or the voice. At a stop nobody waits for its answer. */
  #ask<T>(work: () => Promise<T>, ms = ASK_MS): Promise<T> {
    return asked(this.#p.clock, work, { signal: this.#stop.signal, ms });
  }
  #read(id: string): Call | null {
    return this.#p.store().readTx((r) => findCall(r, id));
  }

  async #run(id: string, live: Running): Promise<void> {
    const c = this.#read(id);
    if (c === null || !UNDER_WAY.has(c.state)) return;
    if (c.state === 'dialling' || c.state === 'connected') {
      await this.#resume(c, live);
      return;
    }
    // One that was signed before a start is ended there: nothing is dialled that nobody waits for any more.
    if (c.state !== 'signed') return;
    await this.#dial(c, live);
  }

  // -- Before the number is dialled

  async #dial(c: Call, live: Running): Promise<void> {
    const p = this.#p;
    FAULT: await faultAt('call_signed');
    const spent = { now: NOTHING };
    let ready: { conn: Connected; sheet: CallSheet; marked: Call };
    try {
      ready = await this.#proved(c, live, spent);
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      if (!(e instanceof NotCallable)) p.log().info('calls.not_called', { why: whyOf(e) });
      settleCall(p, c, spent.now);
      const over = this.#over(c, ['signed', 'checked'], 'failed', {
        ...{ outcome: 'not_called', note: whyOf(e), costMicro: spent.now.micro },
      });
      if (e instanceof Stale && over !== null) await this.#anew(over);
      return;
    }
    const { conn, sheet, marked } = ready;
    FAULT: await faultAt('after_call_mark');
    // From here on the signature is used up, whatever happens.
    if (live.hangUp) {
      settleCall(p, marked, spent.now);
      this.#over(marked, DIALLED, 'failed', {
        ...{ outcome: 'not_called', note: whyOf(new NotCallable(beforeDial(live))) },
        costMicro: spent.now.micro,
      });
      return;
    }
    const taken = await this.#order(conn, { call: marked, sheet }, live);
    // The next start asks the service what became of it.
    if (this.#stop.signal.aborted) return;
    if ('not' in taken) {
      const none = { callId: c.id, mostMicro: sheet.mostMicro, seconds: 0, ownerSeconds: 0 };
      const took = { ...none, lookUpMicro: spent.now.micro };
      spent.now = await spentOn(conn, took, (work) => this.#ask(work));
      if (this.#stop.signal.aborted) return;
      settleCall(p, marked, spent.now);
      const why = taken.not;
      const over = this.#over(marked, DIALLED, 'failed', {
        ...(why === null
          ? { outcome: 'failed' as const, note: 'The phone service did not take the call.' }
          : { outcome: 'not_called' as const, note: whyOf(why) }),
        costMicro: spent.now.micro,
      });
      if (why instanceof Stale && over !== null) await this.#anew(over);
      return;
    }
    let { id } = taken;
    if (id === null) {
      id = await this.#search(marked, conn.phone, live);
      if (this.#stop.signal.aborted) return;
      if (id === null) {
        this.#unknown(marked);
        return;
      }
    }
    const kept = this.#keepId(marked, id);
    FAULT: await faultAt('after_call_id');
    live.talk = this.#talkFor(kept, { phone: conn.phone, id, sheet }, live);
    await this.#follow(kept, { phone: conn.phone, rates: conn.rates, id }, live);
  }

  /** The one who talks. What it may say and agree to is the sheet, and it is held by code. */
  #talkFor(c: Call, o: { phone: Phone; id: string; sheet: CallSheet }, live: Running): Talk {
    const { sheet, phone, id } = o;
    const { asks, tells, mayAgree, callback, opening, mostSeconds } = sheet;
    const name = this.#p.store().readTx((r) => provedCallback(r)?.name ?? '');
    const order = {
      ...{ callId: c.id, serviceId: id, way: 'out' as const, name, callback: callback.number, opening },
      ...{ signed: { asks, tells, mayAgree }, mostSeconds, brief: () => briefOut(sheet, name) },
      given: () => [name],
      rings: () => this.#p.store().readTx((r) => provedCallback(r)?.number ?? null),
      calls: (need: Parameters<Wanted>[1]) => this.#wanted(c.id, need),
      changed: () => this.#redraw(c.id),
      hangUp: () => {
        live.hangUp = true;
      },
    };
    return new Talk(this.#p, { order, phone, live: this.#lines });
  }
  #redraw(id: string): void {
    const p = this.#p;
    p.store().tx((t) => {
      const c = findCall(t, id);
      if (c !== null) drawCard(p, t, c);
    });
    p.followed();
  }

  /** Looks everything up once more, and uses the signature up. Whatever is another now throws. */
  async #proved(
    c: Call,
    live: Running,
    spent: { now: Spent },
  ): Promise<{ conn: Connected; sheet: CallSheet; marked: Call }> {
    const p = this.#p;
    const store = p.store();
    const { signal } = this.#stop;
    const { request, sheet } = c;
    if (request === null || sheet === null) throw new NotCallable('it was removed');
    store.readTx((r) => this.#requireSame(r, c, sheet, live));
    // Asked at both ends: the look-ups are paid for with this service, and the call goes out through it.
    requireService(sheet, await connected(p, signal));
    const page = await lookAtPage(p, { space: c.space, wish: request }, signal);
    const { phone, rates } = await connected(p, signal);
    spent.now = { micro: rates.lookUp, units: { number_lookup: 1 } };
    const line = await lookUpLine(p, phone, sheet.number, signal);
    FAULT: await faultAt('call_looked');
    store.tx((t) => {
      const looked = [...c.looked, page, line];
      move(t, c.id, { from: ['signed'], to: 'checked', now: p.clock.now() }, { looked });
    });
    const conn = await connected(p, signal);
    requireService(sheet, conn);
    FAULT: await faultAt('before_call_mark');
    const marked = store.tx((t) => {
      const now = p.clock.now();
      this.#requireSame(t, c, sheet, live);
      if ([page, line].some((x) => now - x.at > FRESH_MS))
        throw new NotCallable('the look-ups took too long, so they may be out of date');
      const dialling = move(t, c.id, { from: ['checked'], to: 'dialling', now }, { diallingAt: now });
      if (dialling !== null)
        beginTalk(t, { callId: c.id, way: 'out', threadId: c.threadId, newId: p.newId, now });
      return dialling;
    });
    if (marked === null) throw new NotCallable('it was ended before anything was dialled');
    store.tx((t) => drawCard(p, t, marked));
    return { conn, sheet, marked };
  }

  /** What the database alone can say. It is read before the look-ups, in the transaction of the mark, and as it is dialled. */
  #requireSame(r: Reader, c: Call, sheet: CallSheet, live: Running): void {
    const now = this.#p.clock.now();
    if (live.hangUp) throw new NotCallable(beforeDial(live));
    if (!isThere(this.#p, r, c.id)) throw new NotCallable('it was removed');
    if (c.epoch !== epochOf(r)) throw new NotCallable('a backup was put back after it was signed');
    requireAllowed(
      r,
      { ...sheet, page: sheet.facts.page, minutes: sheet.mostSeconds / 60 },
      { space: c.space, now },
    );
    if (now >= sheet.until) throw new NotCallable('the time on the sheet is over');
    const callback = provedCallback(r);
    if (callback === null) throw new NotCallable('there is no number at which you can be called back');
    const isSame =
      callback.number === sheet.callback.number &&
      callback.at === sheet.callback.provedAt &&
      c.request !== null &&
      openingOf(c.request, callback, chosenOf(r).opening) === sheet.opening;
    if (!isSame) throw new Stale('your name, your number or the first words are others now');
    // Nobody has signed this one. Their word alone carries it, and only they know whether a newer one takes it back.
    if (c.authority !== null && 'order' in c.authority && hasSpokenSince(r, c))
      throw new Stale('you have written something since you ordered this call');
  }

  /** The same order goes on as a new sheet, which says what changed and needs a signature of its own. */
  async #anew(c: Call): Promise<void> {
    if (c.request === null || !this.#p.store().readTx((r) => isThere(this.#p, r, c.id))) return;
    const { ordered, heard } = c.request;
    const wish = wishOf(c.request);
    const p = this.#p;
    try {
      await make(p, { wish, ordered, heard, before: c.id, of: c }, this.#stop.signal);
    } catch (e) {
      if (this.#stop.signal.aborted) return;
      p.store().tx((t) => {
        const note = `${c.note ?? ''} No new sheet could be made: ${whyOf(e)}`.trim();
        const now = p.clock.now();
        const told = move(t, c.id, { from: [c.state], to: c.state, now }, { note });
        if (told !== null) drawCard(p, t, told);
      });
    }
  }

  // -- The one dialling

  /**
   * The service's id of the call. Null: nobody can say whether there is one. `not`: it is certain that nobody was rung, and
   * why, where that was our own doing.
   */
  async #order(
    { phone, rates }: Connected,
    { call, sheet: s }: { call: Call; sheet: CallSheet },
    live: Running,
  ): Promise<{ id: string | null } | { not: unknown }> {
    const no: { why: unknown } = { why: null };
    const order = {
      isWanted: (): boolean => {
        if (this.#stop.signal.aborted) return false;
        try {
          this.#p.store().readTx((r) => this.#requireSame(r, call, s, live));
          return true;
        } catch (e) {
          no.why = e;
          return false;
        }
      },
      ...{ actionId: s.actionId, number: s.number, callback: s.callback.number, opening: s.opening },
      ...{ mostSeconds: s.mostSeconds, mostMicro: rates.line(s.mostSeconds), recording: 'off' as const },
    };
    try {
      const { id } = await this.#ask(() => phone.line.dial(order), DIAL_MS);
      FAULT: await faultAt('after_call_dial');
      return { id };
    } catch (e) {
      if (e instanceof LineClosed) closed(this.#p, e);
      if (e instanceof NotTaken || e instanceof LineClosed) return { not: no.why };
      const found = await this.#find(phone, s.actionId);
      if (typeof found === 'string') return { id: null };
      if (found.isDeaf === true) breakOff(live, 'late');
      return { id: found.id };
    }
  }
  /** By our own id, after a lost answer or a start. */
  #find(phone: Phone, actionId: string): Promise<{ id: string; isDeaf?: true } | 'none' | 'silent'> {
    return this.#ask(() => phone.line.ofAction(actionId)).then(
      (found) => (found === 'cannot' ? 'silent' : found),
      () => 'silent' as const,
    );
  }
  /**
   * Silence is no "no": there may be a call that rings or talks to nobody and costs the owner money. So the service is asked
   * for it until the longest call that was signed would be over, and whatever comes up is hung up. Null: there was none, or
   * nobody has said.
   */
  async #search(c: Call, phone: Phone, live: Running): Promise<string | null> {
    const p = this.#p;
    const from = c.diallingAt ?? p.clock.now();
    p.store().tx((t) => {
      const now = p.clock.now();
      const told = move(t, c.id, { from: DIALLED, to: c.state, now }, { note: SEARCHES });
      if (told !== null) drawCard(p, t, told);
    });
    for (;;) {
      const found = await this.#find(phone, c.id);
      if (this.#stop.signal.aborted) return null;
      const passed = p.clock.now() - from;
      if (typeof found !== 'string') {
        breakOff(live, 'late');
        return found.id;
      }
      if (passed >= (found === 'none' ? NONE_MS : longestOf(c))) return null;
      await pause(p.clock, SEARCH_MS, this.#stop.signal);
    }
  }
  #keepId(c: Call, serviceId: string): Call {
    const p = this.#p;
    const now = p.clock.now();
    return p.store().tx((t) => move(t, c.id, { from: [c.state], to: c.state, now }, { serviceId }) ?? c);
  }

  /** At a start. The one who talked is gone with the last process, so what still runs is ended. */
  async #resume(c: Call, live: Running): Promise<void> {
    const { phone } = this.#p;
    if (phone === null) {
      this.#unknown(c);
      return;
    }
    breakOff(live, 'stopped');
    const id = c.serviceId ?? (await this.#search(c, phone, live));
    if (this.#stop.signal.aborted) return;
    if (id === null) {
      this.#unknown(c);
      return;
    }
    const after = this.#p.store().readTx((r) => findTalk(r, c.id)?.cursor ?? 0);
    await catchUp(this.#p, { phone, id, callId: c.id, after }, this.#stop.signal);
    const conn = await connected(this.#p, this.#stop.signal).catch(() => null);
    await this.#follow(this.#keepId(c, id), { phone, rates: conn?.rates ?? null, id }, live);
  }

  // -- While it runs

  async #follow(
    start: Call,
    { phone, rates, id }: Pick<Followed, 'phone' | 'rates' | 'id'>,
    live: Running,
  ): Promise<void> {
    const p = this.#p;
    const { signal } = this.#stop;
    const { sheet } = start;
    const mostSeconds = sheet?.mostSeconds ?? 0;
    const { talk } = live;
    const connect = (x: Call): Call => this.#connected(x);
    const talking = talk?.run();
    let c = start;
    const news = await follow(
      p,
      {
        ...{ phone, rates, id, callId: c.id, mostSeconds, mostMicro: sheet?.mostMicro ?? 0 },
        ...{ paidMicro: rates?.lookUp ?? 0, isConnected: c.state === 'connected' },
        until: (c.diallingAt ?? p.clock.now()) + longestOf(c),
        isThere: () => p.store().readTx((r) => isThere(p, r, c.id)),
        async connected() {
          c = connect(c);
          talk?.begun();
          p.followed();
          FAULT: await faultAt('call_connected');
        },
      },
      live,
      signal,
    ).finally(() => talk?.stop());
    const end = (await talking) ?? null;
    if (news === 'stopped') return;
    if (news !== null) await this.#ended(c, { phone, rates, end, live }, news);
    else if (c.state === 'connected') this.#lostSight(c);
    else this.#unknown(c);
  }

  #connected(c: Call): Call {
    const p = this.#p;
    return p.store().tx((t) => {
      const now = p.clock.now();
      const next = move(t, c.id, { from: ['dialling'], to: 'connected', now });
      setTalk(t, c.id, { since: now });
      return next === null ? c : drawCard(p, t, next);
    });
  }

  // -- The end

  async #ended(
    c: Call,
    o: { phone: Phone; rates: Rates | null; end: TalkEnd | null; live: Running },
    news: Over,
  ): Promise<void> {
    const p = this.#p;
    const { phone, rates, end, live } = o;
    const seconds = Math.max(0, Math.ceil(news.seconds));
    const came = cameOf({ ...news, seconds }, live, end);
    const took = {
      ...{ callId: c.id, mostMicro: c.sheet?.mostMicro ?? 0, lookUpMicro: rates?.lookUp ?? 0, seconds },
      ...(news.costMicro === undefined ? {} : { costMicro: news.costMicro }),
      ownerSeconds: end?.ownerSeconds ?? 0,
    };
    const { costs, ...spent } = await spentOn({ phone, rates }, took, (work) => this.#ask(work));
    const heard = came.isTalk ? await this.#ask(() => phone.voice.note(c.id)).catch(() => null) : null;
    if (!this.#stop.signal.aborted)
      await lastWords(p, { phone, id: c.serviceId ?? null, callId: c.id }, this.#stop.signal);
    live.talk?.closes();
    FAULT: await faultAt('before_call_end');
    if (this.#stop.signal.aborted) return;
    settleCall(p, c, spent);
    this.#over(c, DIALLED, came.isTalk ? 'done' : 'failed', {
      ...{ outcome: came.outcome, seconds, costMicro: spent.micro, note: noteOf(came, heard) },
      ...(costs === undefined ? {} : { costs }),
      ...(news.wantsNoCalls === true || end?.wantsNoCalls === true ? { wantsNoCalls: true as const } : {}),
    });
    FAULT: await faultAt('after_call_end');
  }

  /** Somebody had answered, that much is certain. How long it went on nobody can say, so it counts in full. */
  #lostSight(c: Call): void {
    const most = c.sheet?.mostMicro ?? 0;
    settleCall(this.#p, c, { micro: most, units: { number_lookup: 1 }, estimated: true });
    this.#over(c, DIALLED, 'done', {
      ...{ outcome: 'cut', costMicro: most },
      note: 'They answered, and the call was cut off. The phone service cannot say how long it took.',
    });
  }
  #unknown(c: Call): void {
    const most = c.sheet?.mostMicro ?? 0;
    settleCall(this.#p, c, { micro: most, units: { number_lookup: 1 }, estimated: true });
    this.#over(c, DIALLED, 'unknown', {
      ...{ outcome: 'unknown', costMicro: most },
      note:
        'The phone service cannot say whether this call took place. Nothing is dialled again by itself: ' +
        'call them yourself, or ask for a new sheet.',
    });
  }

  #over(
    c: Call,
    from: readonly CallState[],
    to: CallState,
    o: {
      outcome: CallOutcome;
      note: string;
      costMicro: number;
      seconds?: number;
      wantsNoCalls?: true;
      costs?: CallCosts;
    },
  ): Call | null {
    const p = this.#p;
    const { wantsNoCalls, costs, note, ...patch } = o;
    let last: CallLine[] = [];
    const over = p.store().tx((t: Tx) => {
      const now = p.clock.now();
      // The wish is kept whatever has become of the call meanwhile.
      if (wantsNoCalls === true && c.sheet !== null) stopNumber(t, p.ledger(), c.sheet.number, now);
      // Nothing is written about a call whose words were purged.
      const over = move(t, c.id, { from, to, now }, isThere(p, t, c.id) ? { ...patch, note } : patch);
      if (over === null) return null;
      last = endTalk(t, c.id, {
        keeps: isThere(p, t, c.id) && chosenOf(t).keepText,
        costs: costs ?? null,
        now,
      });
      endWanted(t, c.id);
      return drawCard(p, t, over);
    });
    this.#lines.over(c.id, last);
    p.followed();
    return over;
  }
}

/** What the card says while nobody knows whether there is a call. */
const SEARCHES =
  'The phone service has not said whether it took the call. It is asked again, and the call is hung up as soon as it shows.';
/** From the order on: so long the longest call that was signed can take. */
const longestOf = (c: Call): number => RING_MS + (c.sheet?.mostSeconds ?? 0) * 1000 + SLACK_MS;
const beforeDial = ({ why }: Running): string =>
  why === 'stopped'
    ? 'the bot had to stop on its Mac before anything was dialled'
    : 'you ended it before anything was dialled';

/** False once a purge has taken its words, or is about to. */
const isThere = (p: CallParts, r: Reader, id: string): boolean =>
  !p.forgotten.has(id) && (findCall(r, id)?.request ?? null) !== null;

function requireService(sheet: CallSheet, { service, rates }: Connected): void {
  const { accountId, generation } = service;
  if (!sameJson(sheet.service, { accountId, generation }))
    throw new Stale('the phone service was connected anew since you signed');
  if (rates.most(sheet.mostSeconds) > sheet.mostMicro)
    throw new Stale('the call would cost more now than you signed for');
}
