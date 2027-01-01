import type {
  AnsweringSheet,
  AnsweringWish,
  CallAnswer,
  CallLine,
  CallNeed,
  Labels,
  OwnerSigned,
} from '@xinu/proto';
import { pause } from '../../clock.ts';
import type { TimeRange } from '../../connectors/calendar/time.ts';
import { noticeThread, putNotice } from '../../engine/health.ts';
import { type Reader, epochOf, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { sameJson } from '../../policy/case.ts';
import type { CallContext } from '../../ports.ts';
import { type Tx, openOf } from '../../store/index.ts';
import { provedCallback } from '../callback.ts';
import { AFTER_MS } from '../card.ts';
import { chosenOf } from '../choice.ts';
import { cameOf, noteOf } from '../came.ts';
import {
  type Over,
  type Running,
  breakOff,
  follow,
  lastWords,
  leave,
  ownerEnds,
  running,
} from '../follow.ts';
import { LineClosed, type Phone, type Ringing } from '../line.ts';
import { type Connected, asked, closed, connected } from '../look.ts';
import { whyOf } from '../make.ts';
import { type Rates, hold } from '../money.ts';
import { spentInMonth } from '../month.ts';
import { inWords } from '../page.ts';
import { type CallParts, NotCallable } from '../parts.ts';
import { plainNumber } from '../numbers.ts';
import { type AnsweredCalls, inTalk } from '../service.ts';
import { settleCall, stepIdOf } from '../settle.ts';
import { answeringOn, isReached, lineOn, offer, signSheet } from '../sheets.ts';
import { spentOn } from '../spent.ts';
import { briefIn } from '../talk/brief.ts';
import { beginTalk, endTalk, findTalk, quietRun, setTalk } from '../talk/lines.ts';
import type { Live } from '../talk/live.ts';
import type { Reply } from '../talk/reply.ts';
import { Talk, type TalkEnd } from '../talk/talk.ts';
import { greetingFor } from '../talk/words.ts';
import { ANSWERED, endWanted } from '../wanted.ts';
import { drawIn, nameOf } from './card.ts';
import type { Keeper } from './keeper.ts';
import {
  type InCall,
  type InState,
  RUNS,
  findIn,
  findPromise,
  insUnderWay,
  insertIn,
  isTaken,
  moveIn,
  promisesOf,
} from './store.ts';
import { promiseWords, spoken } from './times.ts';

const ASK_MS = 10_000;
const RING_ASK_MS = 40_000;
/** So long after an error, and while nothing may be answered. */
const AGAIN_MS = 5000;
/** So many callers at a time. The next one hears it ring. */
const MOST_AT_ONCE = 3;
const DAY_MINUTES = 24 * 60;

const late = (why: string): never => {
  throw new XinuError('conflict', why);
};
const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

export interface AnswerParts {
  lines: Live;
  wanted: (callId: string, need: CallNeed) => void;
  keeper: Keeper;
  /** The name in the address book under this number. Null: there is none. */
  personAt: (r: Reader, space: string, number: string) => string | null;
}

/**
 * Answers the owner's telephone while the sheet for it is in force (R-698). Who calls is somebody unknown, whatever number is
 * shown: they are told nothing of the owner, and nothing that they say is an order.
 */
export class Answers implements AnsweredCalls {
  readonly #p: CallParts;
  readonly #o: AnswerParts;
  readonly #live = new Map<string, Running>();
  readonly #stop = new AbortController();
  #isLeaving = false;
  #listening: Promise<void> = Promise.resolve();
  /** Wakes the one who waits for a sheet. */
  #wake: AbortController = new AbortController();

  constructor(p: CallParts, o: AnswerParts) {
    this.#p = p;
    this.#o = o;
  }

  // -- The sheet

  async offer(w: AnsweringWish): Promise<AnsweringSheet> {
    const p = this.#p;
    if (!p.canAnswer) return late('answering is not available on this line');
    if (w.monthMicro <= 0) return wrong('say how much answering may cost in a month');
    const { appointments: times } = w;
    if (times !== undefined) requireTimes(times);
    const { service, rates } = await connected(p).catch(inWords);
    if (!service.answers) return late('this phone service does not tell of calls to its number');
    return p.store().readTx((r) => {
      const me = provedCallback(r) ?? late('say first where you are reached: the bot rings you there');
      const mostSeconds = w.minutes * 60;
      return {
        service: { accountId: service.accountId, generation: service.generation },
        ...{ name: me.name, greeting: greetingFor(me.name, chosenOf(r).opening) },
        callback: { number: me.number, provedAt: me.at },
        ...(times === undefined ? {} : { appointments: times }),
        // Nothing is looked up before a call is answered.
        ...{ mostSeconds, mostMicro: rates.most(mostSeconds) - rates.lookUp, monthMicro: w.monthMicro },
      };
    });
  }
  put(t: Tx, sheet: AnsweringSheet): { sheet: AnsweringSheet } {
    offer(t, 'answering', sheet, this.#p.clock.now());
    return { sheet };
  }
  sign(t: Tx, authority: OwnerSigned, c: CallContext): void {
    const { signed } = c;
    if (!this.#p.canAnswer) return late('answering is not available on this line');
    if (signed?.kind !== 'answering') return wrong('this is no signature for answering');
    const line = lineOn(t);
    if (line === null || line.service.accountId !== signed.sheet.service.accountId)
      return late('the phone service is another one since this sheet');
    if (!isReached(signed.sheet, t)) return late('you are reached at another number since this sheet');
    signSheet(t, 'answering', { signed: signed.sheet, authority, now: this.#p.clock.now() });
    openOf(t).afterCommit.push(() => this.look());
  }

  // -- Listening

  /** Something changed that decides whether anybody is answered. */
  look(): void {
    this.#wake.abort();
  }
  /** Live calls already ask for the carrier's status continuously, including through a disconnection. */
  recover(): void {
    const { phone } = this.#p;
    if (this.#isLeaving || phone === null) return;
    for (const c of this.#p.store().readTx(insUnderWay)) {
      if (this.#live.has(c.id) || this.#live.has(c.serviceId)) continue;
      this.#go(c.id, (live) => {
        // Nobody from the previous process is still talking. Hang up before asking for prices or words.
        breakOff(live, 'stopped');
        return this.#follow(c, { phone, rates: null, sheet: null }, live);
      });
    }
  }
  start(): void {
    this.recover();
    // Still close any call left by a previous build. Do no new work on the calendar or line.
    if (!this.#p.canAnswer) return;
    void this.#o.keeper.settleAll().catch((e: unknown) => this.#p.log().error('calls.promise', e));
    this.#listening = this.#listen();
  }
  /** Whether a caller is on the line. What is written for them in a calendar is a part of their call. */
  get isBusy(): boolean {
    return this.#live.size > 0;
  }
  async stop(): Promise<void> {
    this.#isLeaving = true;
    await leave(this.#p.clock, this.#live.values());
    this.#stop.abort();
    this.#wake.abort();
    for (const l of this.#live.values()) l.talk?.stop();
    const lives = [...this.#live.values()].map((l) => l.done);
    await Promise.allSettled([this.#listening, this.#o.keeper.stop(), ...lives]);
  }
  hangUpAll(): void {
    for (const live of this.#live.values()) breakOff(live, 'paused');
  }
  talk(id: string): Talk | null {
    return this.#live.get(id)?.talk ?? null;
  }

  /** What is in force now. Null: nobody is answered. */
  #sheet(): AnsweringSheet | null {
    if (this.#p.phone === null) return null;
    return this.#p.store().readTx((r) => (isPaused(r) || lineOn(r) === null ? null : answeringOn(r)));
  }
  async #listen(): Promise<void> {
    const { clock, phone } = this.#p;
    const { signal } = this.#stop;
    while (phone !== null && !signal.aborted) {
      if (this.#wake.signal.aborted) this.#wake = new AbortController();
      const both = AbortSignal.any([signal, this.#wake.signal]);
      if (this.#sheet() === null) {
        // It costs nothing to look again, and a pause ends without a word to this one.
        await pause(clock, AGAIN_MS * 6, both);
        continue;
      }
      try {
        const all = await asked(clock, (s) => phone.line.ringing(s), { signal: both, ms: RING_ASK_MS });
        for (const ring of all) this.#rings(ring);
        // Those that are not taken are told of again at once.
        await pause(clock, all.length > 0 ? 500 : 20, both);
      } catch (e) {
        if (e instanceof LineClosed) closed(this.#p, e);
        await pause(clock, AGAIN_MS, both);
      }
    }
  }
  #rings(ring: Ringing): void {
    const isHere = this.#p.store().readTx((r) => isTaken(r, ring.id));
    // Each is known by the name of the service and, once it is written down, by ours too.
    const atOnce = new Set(this.#live.values()).size;
    if (isHere || this.#isLeaving || this.#live.has(ring.id) || atOnce >= MOST_AT_ONCE) return;
    this.#go(ring.id, (live) => this.#answer(ring, live));
  }
  #go(key: string, work: (live: Running) => Promise<void>): void {
    const live = running();
    this.#live.set(key, live);
    live.done = work(live)
      .catch((e: unknown) => {
        if (!this.#stop.signal.aborted) this.#p.log().error('calls.answer', e);
      })
      .finally(() => {
        for (const [k, x] of this.#live) if (x === live) this.#live.delete(k);
      });
  }
  #ask<T>(work: () => Promise<T>, ms = ASK_MS): Promise<T> {
    return asked(this.#p.clock, work, { signal: this.#stop.signal, ms });
  }

  // -- One call

  async #answer(ring: Ringing, live: Running): Promise<void> {
    const p = this.#p;
    const sheet = this.#sheet();
    if (sheet === null) return;
    let conn: Connected;
    try {
      conn = await connected(p, this.#stop.signal);
      requireSame(sheet, conn);
      p.store().readTx((r) => requireSpend(r, sheet, p.clock.now()));
    } catch (e) {
      // It rings on, as it would without the bot.
      p.log().info('calls.not_answered', { why: whyOf(e) });
      return;
    }
    const { phone, rates } = conn;
    // Everything above took a while: a switch, a pause or another number of the owner counts up to the last moment.
    const isWanted = (): boolean => !this.#isLeaving && sameJson(this.#sheet(), sheet);
    if (!isWanted()) return;
    const c = this.#begin(ring, sheet, rates);
    if (c === null) return;
    this.#live.set(c.id, live);
    const order = {
      ...{ actionId: c.id, greeting: sheet.greeting, mostSeconds: sheet.mostSeconds },
      ...{ mostMicro: rates.line(sheet.mostSeconds), recording: 'off' as const, endsAt: c.endsAt },
      isWanted: () => this.#live.get(c.id) === live && !live.hangUp && p.clock.now() < c.endsAt && isWanted(),
    };
    const taken = await this.#ask(() => phone.line.take(ring.id, order)).catch((e: unknown) => {
      if (e instanceof LineClosed) closed(p, e);
      return e instanceof LineClosed ? ('gone' as const) : ('unsure' as const);
    });
    if (this.#stop.signal.aborted) return;
    if (taken === 'gone') {
      // The greeting was made before anybody picked up.
      const none = { callId: c.id, mostMicro: c.mostMicro, lookUpMicro: 0, seconds: 0, ownerSeconds: 0 };
      const spent = await spentOn(conn, none, (work) => this.#ask(work));
      if (this.#stop.signal.aborted) return;
      settleCall(p, c, spent);
      this.#over(c, 'failed', { costMicro: spent.micro });
      return;
    }
    const slots = this.#slotsFor(sheet);
    live.talk = this.#talkFor(c, { phone, sheet, slots }, live);
    p.store().tx((t) => drawIn(p, t, c));
    await this.#follow(c, { phone, rates, sheet }, live);
  }

  /** Written before it is taken: whatever becomes of this process, the money and the call are known. */
  #begin(ring: Ringing, sheet: AnsweringSheet, rates: Rates): InCall | null {
    const p = this.#p;
    const [id, now] = [p.newId('act'), p.clock.now()];
    const begun = p.store().tx((t) => {
      const threadId = noticeThread(t);
      return threadId === null || isTaken(t, ring.id)
        ? null
        : { threadId, runId: quietRun(t, { threadId, newId: p.newId, now, mostMicro: sheet.mostMicro }) };
    });
    if (begun === null) return null;
    const { threadId, runId } = begun;
    let reservationId: string;
    try {
      const held = { runId, stepId: stepIdOf(id), amountMicro: sheet.mostMicro, rates };
      reservationId = hold(p.budget().beside(), held);
    } catch (e) {
      p.log().info('calls.not_answered', { why: whyOf(e) });
      return null;
    }
    try {
      return p.store().tx((t) => {
        const at = t.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]);
        const space = String(at?.['space']);
        const number = ring.number === null ? null : plainNumber(ring.number);
        const maybe = number === null ? null : this.#o.personAt(t, space, number);
        // The times that are offered come from a calendar, so the call goes with it when that is forgotten.
        const privateSources = sheet.appointments === undefined ? [] : [sheet.appointments.accountId];
        const labels: Labels = { spaces: [space], private: true, untrusted: true, privateSources };
        insertIn(
          t,
          {
            ...{
              id,
              serviceId: ring.id,
              bot: String(at?.['bot']),
              space,
              threadId,
              runId,
              epoch: epochOf(t),
            },
            ...{ number, reservationId, mostMicro: sheet.mostMicro, labels },
            endsAt: now + sheet.mostSeconds * 1000,
            caller: {
              ...{ kind: 'call' as const, ...(number === null ? {} : { number }) },
              ...(maybe === null ? {} : { maybe: maybe.slice(0, 60) }),
            },
          },
          now,
        );
        beginTalk(t, { callId: id, way: 'in', threadId, newId: p.newId, now });
        return findIn(t, id);
      });
    } catch (e) {
      p.budget().beside().settle(reservationId, null);
      throw e;
    }
  }

  /** Read once for each call, so that a number on the list means the same time to its end. */
  #slotsFor({ appointments }: AnsweringSheet): { now: TimeRange[] } {
    const slots: { now: TimeRange[] } = { now: [] };
    if (appointments !== undefined)
      void this.#o.keeper.slots(appointments, this.#stop.signal).then(
        (all) => (slots.now = all ?? []),
        () => undefined,
      );
    return slots;
  }

  #talkFor(
    c: InCall,
    o: { phone: Phone; sheet: AnsweringSheet; slots: { now: TimeRange[] } },
    live: Running,
  ): Talk {
    const { phone, sheet, slots } = o;
    const p = this.#p;
    const times = sheet.appointments ?? null;
    const zone = times?.zone ?? Temporal.Now.timeZoneId();
    const free = (): string[] => slots.now.map((s) => spoken(s.start, zone));
    const now = (): InCall => p.store().readTx((r) => findIn(r, c.id)) ?? c;
    const order = {
      ...{ callId: c.id, serviceId: c.serviceId, way: 'in' as const, name: sheet.name, signed: null },
      ...{ callback: sheet.callback.number, opening: sheet.greeting, mostSeconds: sheet.mostSeconds },
      brief: () =>
        briefIn({
          ...{ name: sheet.name, now: spoken(p.clock.now(), zone), free: free(), known: isKnown(now()) },
          ...{ minutes: times?.minutes ?? null, mayMove: times?.mayMove === true },
        }),
      given: () => [sheet.name, ...free()],
      keep: (wish: NonNullable<Reply['promise']>) =>
        this.#o.keeper.keep(now(), wish, { times, slots: slots.now, signal: this.#stop.signal }),
      owes: (what: Parameters<Keeper['owe']>[1]) => this.#o.keeper.owe(now(), what),
      letGo: (id: string) => this.#o.keeper.letGo(c.id, id),
      rings: () => p.store().readTx((r) => provedCallback(r)?.number ?? null),
      heeds: (said: Pick<Reply, 'caller' | 'flag'>) => this.#heeds(c.id, said),
      calls: (need: CallNeed) => this.#o.wanted(c.id, need),
      changed: () => this.redraw(c.id),
      hangUp: () => {
        live.hangUp = true;
      },
    };
    return new Talk(p, { order, phone, live: this.#o.lines });
  }
  /** Who they say they are, in their own words. */
  #heeds(id: string, { caller, flag }: Pick<Reply, 'caller' | 'flag'>): void {
    if (caller === undefined && flag !== 'urgent') return;
    const p = this.#p;
    p.store().tx((t) => {
      const c = findIn(t, id);
      if (c === null || c.isGone || p.forgotten.has(id)) return;
      const clean = (x: string, most: number): string => t.clean(x, c.threadId).slice(0, most);
      const now = {
        ...c.caller,
        ...(flag === 'urgent' ? { kind: 'urgent' as const } : {}),
        ...(caller?.name === undefined ? {} : { name: clean(caller.name, 60) }),
        ...(caller?.wants === undefined ? {} : { wants: clean(caller.wants, 400) }),
      };
      const moved = moveIn(t, id, RUNS, { caller: now }, p.clock.now());
      if (moved !== null) drawIn(p, t, moved);
    });
  }
  redraw(id: string): void {
    const p = this.#p;
    p.store().tx((t) => {
      const c = findIn(t, id);
      if (c?.cardId != null) drawIn(p, t, c);
    });
    p.followed();
  }

  async #follow(
    c: InCall,
    o: { phone: Phone; rates: Rates | null; sheet: AnsweringSheet | null },
    live: Running,
  ): Promise<void> {
    const p = this.#p;
    const { phone, rates, sheet } = o;
    const { signal } = this.#stop;
    const { talk } = live;
    const talking = talk?.run();
    const mostSeconds = sheet?.mostSeconds ?? 0;
    const news = await follow(
      p,
      {
        ...{ phone, rates, id: c.serviceId, callId: c.id, mostSeconds, mostMicro: c.mostMicro, paidMicro: 0 },
        ...{ isConnected: c.state === 'connected', until: Infinity, endsAt: c.endsAt },
        // A purge ends the talk before the call is over.
        isThere: () => !p.forgotten.has(c.id) && p.store().readTx((r) => findTalk(r, c.id)?.endedAt === null),
        connected: () => {
          p.store().tx((t) => {
            const now = p.clock.now();
            const next = moveIn(t, c.id, ['taken'], { state: 'connected' }, now);
            setTalk(t, c.id, { since: now });
            if (next !== null) drawIn(p, t, next);
          });
          talk?.begun();
          p.followed();
        },
      },
      live,
      signal,
    ).finally(() => talk?.stop());
    const end = (await talking) ?? null;
    if (news === 'stopped') return;
    if (news === null) {
      settleCall(p, c, { micro: c.mostMicro, units: {}, estimated: true });
      this.#over(c, 'unknown', { costMicro: c.mostMicro });
    } else {
      const finalRates = rates ?? (await connected(p, signal).catch(() => null))?.rates ?? null;
      await this.#ended(c, { phone, rates: finalRates, end, live }, news);
    }
  }

  async #ended(
    c: InCall,
    o: { phone: Phone; rates: Rates | null; end: TalkEnd | null; live: Running },
    news: Over,
  ): Promise<void> {
    const p = this.#p;
    const { phone, rates, end, live } = o;
    const seconds = Math.max(0, Math.ceil(news.seconds));
    const took = {
      ...{ callId: c.id, mostMicro: c.mostMicro, lookUpMicro: 0, seconds },
      ...(news.costMicro === undefined ? {} : { costMicro: news.costMicro }),
      ownerSeconds: end?.ownerSeconds ?? 0,
    };
    const { costs, ...spent } = await spentOn({ phone, rates }, took, (work) => this.#ask(work));
    const came = cameOf({ ...news, seconds }, live, end, 'in');
    const heard = came.isTalk ? await this.#ask(() => phone.voice.note(c.id)).catch(() => null) : null;
    if (this.#stop.signal.aborted) return;
    await lastWords(p, { phone, id: c.serviceId, callId: c.id }, this.#stop.signal);
    live.talk?.closes();
    if (this.#stop.signal.aborted) return;
    settleCall(p, c, spent);
    this.#over(c, came.isTalk ? 'done' : 'failed', {
      ...{ costMicro: spent.micro, seconds, ...(costs === undefined ? {} : { costs }) },
      ...{ note: noteOf(came, heard), isCut: came.outcome === 'cut' },
      isSpam: end?.isSpam === true,
    });
  }

  #over(
    c: InCall,
    state: InState,
    o: {
      costMicro: number;
      seconds?: number;
      note?: string;
      costs?: Parameters<typeof endTalk>[2]['costs'];
      isSpam?: boolean;
      isCut?: boolean;
    },
  ): void {
    const p = this.#p;
    let last: CallLine[] = [];
    p.store().tx((t) => {
      const now = p.clock.now();
      const before = findIn(t, c.id);
      if (before === null) return;
      const isGone = before.isGone || p.forgotten.has(c.id);
      const note = t.clean((o.note ?? '').replace(/\s+/gu, ' ').trim(), c.threadId).slice(0, 1000);
      const patch = {
        ...{ state, costMicro: o.costMicro, isCut: o.isCut === true ? (1 as const) : (0 as const) },
        ...(isGone ? {} : { note }),
        ...(o.seconds === undefined ? {} : { seconds: o.seconds }),
        ...(o.isSpam === true && !isGone ? { caller: { ...before.caller, kind: 'spam' as const } } : {}),
      };
      const over = moveIn(t, c.id, RUNS, patch, now);
      if (over === null) return;
      last = endTalk(t, c.id, { keeps: !isGone && chosenOf(t).keepText, costs: o.costs ?? null, now });
      endWanted(t, c.id);
      // One that had hung up before it was taken has no card, and is no news.
      if (over.cardId === null) return;
      drawIn(p, t, over);
      if (over.caller.kind !== 'spam' && !isGone) tellAnswered(t, over);
    });
    this.#o.lines.over(c.id, last);
    p.followed();
  }

  // -- The card

  answered(t: Tx, id: string, a: CallAnswer, by: CallContext): void {
    const p = this.#p;
    const c = findIn(t, id) ?? late('there is no such call any more');
    const isOver = !RUNS.includes(c.state);
    switch (a.kind) {
      case 'whisper':
      case 'take':
      case 'hand_back':
        return inTalk(t, this.talk(id), a);
      case 'hang_up':
        if (isOver) return late('there is no call');
        openOf(t).afterCommit.push(() => {
          const live = this.#live.get(id);
          if (live !== undefined) ownerEnds(live);
        });
        return;
      case 'undo': {
        if (!p.canAnswer) return late('answering is not available on this line');
        const when = findPromise(t, a.promise)?.what ?? '';
        const is = this.#o.keeper.undo(t, id, a.promise);
        if (is === 'none') return late('this cannot be taken back any more');
        drawIn(p, t, c);
        // The caller may still be on the line, and whoever talks to them may not call it set or moved any more.
        if (is === 'asks') openOf(t).afterCommit.push(() => this.talk(id)?.takenBack(when));
        if (is === 'asks')
          openOf(t).afterCommit.push(
            () => void this.#o.keeper.settle(a.promise).catch((e: unknown) => p.log().error('calls.undo', e)),
          );
        return;
      }
      case 'close':
        if (!isOver) return late('it is under way: hang up instead');
        drawIn(p, t, c, { by: by.deviceId });
        return;
      case 'number':
      case 'code':
      case 'other_number':
      case 'again':
      case 'never':
        return late('this call was made to you, so that has no meaning here');
    }
  }
  /** Puts away the cards of calls that have been over for a day. */
  upkeep(t: Tx, now: number): void {
    const old = t
      .prepare(
        `SELECT i.call_id FROM call_ins i JOIN cards k ON k.id = i.card_id
         WHERE k.state = 'open' AND i.state NOT IN ('taken', 'connected') AND i.updated_at <= ?`,
      )
      .all([now - AFTER_MS]);
    for (const row of old) {
      const c = findIn(t, String(row['call_id']));
      if (c !== null) drawIn(this.#p, t, c, { by: null });
    }
  }
}

/** The short note afterwards: who, what they want, and what was promised. The card has Undo for each of it. */
function tellAnswered(t: Tx, c: InCall): void {
  const kept = promisesOf(t, c.id).filter(
    (x) => x.state === 'made' || x.state === 'open' || x.state === 'unsure',
  );
  const wants = c.caller.wants === undefined ? '' : ` ${ended(c.caller.wants)}`;
  const promised = kept.length === 0 ? '' : ` Promised: ${kept.map(promiseWords).join('; ')}.`;
  const urgent = c.caller.kind === 'urgent' ? 'Urgent. ' : '';
  const left = findTalk(t, c.id)?.left ?? [];
  const open = left.length === 0 ? '' : ` Still open: ${left.join(' ')}`;
  putNotice(t, {
    ...{ code: ANSWERED, threadId: c.threadId, actions: ['open', 'ack'], labels: c.labels },
    text: `${urgent}${nameOf(c)} called.${wants}${promised}${open}`.slice(0, 1000),
    opens: { place: 'call', id: c.id },
  });
}
const ended = (x: string): string => (/[.!?]$/u.test(x) ? x : `${x}.`);

/** They have said the very name that the address book has under this number. It still proves nothing. */
const isKnown = ({ caller }: InCall): boolean =>
  caller.maybe !== undefined && caller.name?.trim().toLowerCase() === caller.maybe.trim().toLowerCase();

function requireSame(sheet: AnsweringSheet, { service, rates }: Connected): void {
  if (service.accountId !== sheet.service.accountId || service.generation !== sheet.service.generation)
    throw new NotCallable('the phone service was connected anew since you signed');
  if (!service.answers) throw new NotCallable('the phone service does not take calls now');
  if (rates.most(sheet.mostSeconds) - rates.lookUp > sheet.mostMicro)
    throw new NotCallable('answering would cost more now than you signed for');
}
function requireSpend(r: Reader, sheet: AnsweringSheet, now: number): void {
  const { all, answered } = spentInMonth(r, now);
  const line = lineOn(r);
  if (
    answered + sheet.mostMicro > sheet.monthMicro ||
    (line !== null && all + sheet.mostMicro > line.monthMicro)
  )
    throw new NotCallable('it would go over what you have signed for one month');
}
function requireTimes(times: NonNullable<AnsweringWish['appointments']>): void {
  const isTime = (x: string): boolean => /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/u.test(x);
  if (times.minutes < 5 || times.minutes > DAY_MINUTES / 2) return wrong('say how long an appointment is');
  if (times.open.length === 0) return wrong('say when appointments may be offered');
  for (const o of times.open)
    if (!isTime(o.from) || !isTime(o.to) || o.from >= o.to || o.days.length === 0)
      return wrong('these are no hours of a day');
  if (!Intl.supportedValuesOf('timeZone').includes(times.zone) && times.zone !== 'UTC')
    return wrong('there is no such time zone');
}
