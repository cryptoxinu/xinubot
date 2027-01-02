import type { CallAnswer, CallSheet, CardRecord, Json, OwnerSigned } from '@xinu/proto';
import { validateCallAnswer } from '@xinu/proto/validators';
import { type Reader, epochOf, isPaused } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { Visibility } from '../gateway/private.ts';
import { sameJson } from '../policy/case.ts';
import type { OwnerOrder } from '../policy/types.ts';
import type { CallContext } from '../ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import { forgetAsked } from './callback.ts';
import { AFTER_MS, canTryAgain, drawCard, isShownWhole } from './card.ts';
import { Dialler, type Wanted } from './dial.ts';
import { closesAt } from './hours.ts';
import { connected, requireMonth } from './look.ts';
import { closeOpen, goOn, hasSpokenSince, make, newestWord, whyOf } from './make.ts';
import { hold } from './money.ts';
import { type ByOrder, actOf, isUsed, orderOf } from './ordered.ts';
import type { CallParts } from './parts.ts';
import { beginReach, endReach, sendReach } from './reach.ts';
import { releaseOrphans, settleCall, stepIdOf } from './settle.ts';
import { stopNumber } from './stops.ts';
import { callsIn, move, readCall } from './store.ts';
import type { Live } from './talk/live.ts';
import type { Talk } from './talk/talk.ts';
import { type Call, OVER, wishOf } from './types.ts';

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
const late = (why: string): never => {
  throw new XinuError('conflict', why);
};

/** The calls that the bot has answered, as the cards know them. */
export interface AnsweredCalls {
  talk(id: string): Talk | null;
  answered(t: Tx, id: string, a: CallAnswer, by: CallContext): void;
}

/** What the owner does in a call that goes on, once it is written. */
export function inTalk(
  t: Tx,
  talk: Talk | null,
  a: Extract<CallAnswer, { kind: 'whisper' | 'take' | 'hand_back' }>,
): void {
  if (talk === null) return late('there is no call now');
  const after = (fn: () => void): void => void openOf(t).afterCommit.push(fn);
  if (a.kind === 'whisper') {
    const text = t.clean(a.text.replace(/\s+/gu, ' ').trim(), null);
    if (text === '') return wrong('there is nothing in it');
    after(() => talk.whisper(text));
  } else if (a.kind === 'take') after(() => talk.ringOwner());
  else after(() => talk.handBack());
}

type Offered = Call & { sheet: CallSheet };

/** Calls to businesses, up to one dialling for one signature (R-643), and what the owner does while one goes on. */
export class Calls {
  readonly #p: CallParts;
  readonly #dialler: Dialler;
  /** What was begun behind an answer of the owner. */
  readonly #begun = new Set<Promise<void>>();

  /** Calls to the owner, which have cards of the same kind. */
  readonly #answered: AnsweredCalls;

  /** Says whether the owner has ordered an act. Null: only a signature counts. */
  readonly #order: () => OwnerOrder | null;

  constructor(
    p: CallParts,
    o: { lines: Live; wanted: Wanted; answered: AnsweredCalls; order: () => OwnerOrder | null },
  ) {
    this.#p = p;
    this.#order = o.order;
    this.#dialler = new Dialler(p, o);
    this.#answered = o.answered;
  }

  /** The talk of a call that this process follows, whoever has called whom. */
  talk(id: string): Talk | null {
    return this.#dialler.talk(id) ?? this.#answered.talk(id);
  }

  // -- The signature

  /**
   * Holds the whole signed sum. The signature itself was checked by the gateway, and it fits only the sheet that stands on
   * the card, byte for byte.
   */
  async hold(id: string, c: CallContext): Promise<string> {
    return this.#hold(this.#p.store().readTx((r) => this.#requireSigned(r, id, c)));
  }
  async #hold(call: Offered): Promise<string> {
    const p = this.#p;
    const { rates } = await connected(p).catch((e: unknown) => late(whyOf(e)));
    try {
      p.store().readTx((r) => requireMonth(r, call.sheet.mostMicro, p.clock.now()));
    } catch (e) {
      return late(whyOf(e));
    }
    return hold(p.budget().beside(), {
      ...{ runId: call.runId, stepId: stepIdOf(call.id), amountMicro: call.sheet.mostMicro, rates },
    });
  }
  release(reservationId: string): void {
    this.#p.budget().beside().settle(reservationId, null);
  }

  sign(t: Tx, id: string, o: { authority: OwnerSigned; reservationId: string }, c: CallContext): Call {
    this.#requireSigned(t, id, c);
    return this.#sign(t, id, o);
  }
  #sign(t: Tx, id: string, o: { authority: OwnerSigned | ByOrder; reservationId: string }): Call {
    const p = this.#p;
    const now = p.clock.now();
    const { authority, reservationId } = o;
    const { request, threadId } = readCall(t, id);
    const signed =
      move(
        t,
        id,
        { from: ['offered'], to: 'signed', now },
        {
          ...{ authority, reservationId, signedAt: now },
          // Every order up to here is used up by this call, whatever the clock says.
          ...(request === null ? {} : { request: { ...request, heard: newestWord(t, threadId) } }),
        },
      ) ?? late('this sheet was signed or closed already');
    openOf(t).afterCommit.push(() => this.#dialler.go(id));
    return drawCard(p, t, signed);
  }

  /**
   * Dials what waits for a signature without one, where the owner has ordered all of it in their own words in an open app
   * (R-697, R-708). False: the sheet stays as it is, and only a signature on it dials.
   */
  async goByOrder(id: string, stepId: string): Promise<boolean> {
    const p = this.#p;
    let held: string | null = null;
    try {
      const call = p.store().readTx((r) => this.#requireOffered(r, id));
      const message = await orderOf(this.#order(), actOf(call, call.sheet, stepId));
      if (message === null) return false;
      const isFree = (r: Reader): boolean => !isUsed(r, call, call.sheet.number, message);
      if (!p.store().readTx(isFree)) return false;
      const reservationId = await this.#hold(call);
      held = reservationId;
      const isGone = p.store().tx((t) => {
        // The owner may have closed or signed it meanwhile, or said something that the reader has not seen.
        const now = this.#requireOffered(t, id);
        if (hasSpokenSince(t, now) || !isFree(t) || !sameJson(now.sheet, call.sheet)) return false;
        this.#sign(t, id, { authority: { order: message }, reservationId });
        return true;
      });
      if (isGone) held = null;
      return isGone;
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      p.log().info('calls.no_order', { code: e.code });
      return false;
    } finally {
      if (held !== null) this.release(held);
    }
  }

  /** What a call had waited for is there. Whatever the owner had ordered whole goes on by itself. */
  goOn(): Promise<void> {
    return goOn(this.#p, (id) => this.goByOrder(id, `call_order:${id}`));
  }

  #requireSigned(t: Reader, id: string, c: CallContext): Offered {
    if (!new Visibility(t, c.deviceId).thread(readCall(t, id).threadId))
      throw new XinuError('not_found', 'no such call');
    const { signed } = c;
    const { sheet } = readCall(t, id);
    if (sheet === null) return late('this sheet was signed or closed already');
    if (signed?.kind !== 'call' || signed.sheet.actionId !== id || !sameJson(signed.sheet, sheet))
      throw new XinuError('approval_mismatch', 'the signature is for another sheet than the one on the card');
    return this.#requireOffered(t, id);
  }
  #requireOffered(t: Reader, id: string): Offered {
    const call = readCall(t, id);
    const { sheet } = call;
    if (call.state !== 'offered' || sheet === null) return late('this sheet was signed or closed already');
    if (!isShownWhole(t, call)) return late('the card does not show this sheet');
    if (call.epoch !== epochOf(t))
      throw new XinuError('stale_epoch', 'a backup was put back since this sheet');
    if (isPaused(t)) throw new XinuError('paused', 'everything is paused');
    if (this.#p.clock.now() >= sheet.until)
      throw new XinuError('approval_expired', 'the time on this sheet is over');
    return { ...call, sheet };
  }

  // -- The other answers on the card

  answered(t: Tx, card: CardRecord, answer: Json, by: CallContext): 'stays' {
    if (card.kind !== 'call' || !validateCallAnswer(answer)) return wrong('the answer does not fit the card');
    const a: CallAnswer = answer;
    if (card.body.way === 'in') {
      this.#answered.answered(t, card.body.callId, a, by);
      return 'stays';
    }
    const c = readCall(t, card.body.callId);
    if (this.#p.phone === null && a.kind !== 'close' && a.kind !== 'never')
      return late('no phone service is connected: this one can only be closed');
    switch (a.kind) {
      case 'number':
        this.#number(t, c, a);
        break;
      case 'code':
        this.#code(t, c, a.code);
        break;
      case 'other_number':
        this.#otherNumber(t, c);
        break;
      case 'again':
        this.#again(t, c);
        break;
      case 'hang_up':
        if (OVER.has(c.state) || c.state === 'offered' || c.state === 'preparing')
          return late('there is no call');
        this.#after(t, () => this.#dialler.hangUp(c.id));
        break;
      case 'whisper':
      case 'take':
      case 'hand_back':
        inTalk(t, this.#dialler.talk(c.id), a);
        break;
      case 'undo':
        return late('nothing was promised in this call');
      case 'never':
        this.#never(t, c, by.deviceId);
        break;
      case 'close':
        this.#close(t, c, by.deviceId);
        break;
    }
    return 'stays';
  }

  #number(t: Tx, c: Call, a: { name: string; number: string }): void {
    if (c.state !== 'preparing') return late('this call does not ask for a number now');
    const begun = beginReach(t, a, this.#p.clock.now());
    if ('why' in begun) return begun.isLate ? late(begun.why) : wrong(begun.why);
    const { callback, code } = begun;
    this.#redraw(t, c, null);
    this.#later(t, () => this.#sendCode(c, callback.number, code));
  }
  async #sendCode(c: Call, number: string, code: string): Promise<void> {
    const p = this.#p;
    try {
      const { phone, rates } = await connected(p);
      await sendReach(p, { phone, rates, runId: c.runId, of: c.id, number, code });
    } catch (e) {
      p.store().tx((t) => {
        forgetAsked(t);
        const now = readCall(t, c.id);
        this.#redraw(t, now, `The code could not be sent. ${whyOf(e)}`);
      });
    }
  }
  #code(t: Tx, c: Call, code: string): void {
    if (c.state !== 'preparing') return late('this call does not ask for a code now');
    const problem = endReach(t, code, this.#p.clock.now());
    this.#redraw(t, c, problem);
    if (problem === null) this.#later(t, () => this.goOn());
  }
  /** What was offered with the number of before is no longer there to be signed. */
  #otherNumber(t: Tx, c: Call): void {
    if (c.state === 'offered') {
      const now = this.#p.clock.now();
      const back = move(t, c.id, { from: ['offered'], to: 'preparing', now }, { sheet: null, note: null });
      forgetAsked(t);
      if (back !== null) drawCard(this.#p, t, back);
      return;
    }
    if (c.state !== 'preparing') return late('this call does not ask for a number now');
    forgetAsked(t);
    this.#redraw(t, c, null);
  }

  /** Another try: the proofs are looked up anew, and the new sheet needs a signature of its own. */
  #again(t: Tx, c: Call): void {
    const { request: q } = c;
    if (q === null || !canTryAgain(t, c, this.#p.clock.now()))
      return late('there is nothing to try again here');
    const { ordered, heard } = q;
    const wish = wishOf(q);
    this.#later(t, async () => {
      try {
        await make(this.#p, { wish, ordered, heard, before: c.id, of: c });
      } catch (e) {
        const note = `${c.note ?? ''} No new sheet could be made: ${whyOf(e)}`.trim();
        this.#p.store().tx((x) => this.#redraw(x, readCall(x, c.id), note));
      }
    });
  }

  #never(t: Tx, c: Call, by: string): void {
    const { request: q } = c;
    if (q === null) return late('it was removed');
    stopNumber(t, this.#p.ledger(), q.number, this.#p.clock.now());
    // Of every talk, as nobody signs for this number any more.
    for (const x of callsIn(t, ['preparing', 'offered']))
      if (x.request?.number === q.number) closeOpen(this.#p, t, x, 'This number is never called again.', by);
    const now = readCall(t, c.id);
    if (OVER.has(now.state) && OVER.has(c.state)) drawCard(this.#p, t, now, { by });
    else if (!OVER.has(now.state)) this.#after(t, () => this.#dialler.hangUp(c.id));
  }
  #close(t: Tx, c: Call, by: string): void {
    if (OVER.has(c.state)) {
      drawCard(this.#p, t, c, { by });
      return;
    }
    if (closeOpen(this.#p, t, c, 'You closed it.', by) === null) late('it is under way: hang up instead');
  }

  #redraw(t: Tx, c: Call, note: string | null): void {
    const now = this.#p.clock.now();
    drawCard(this.#p, t, move(t, c.id, { from: [c.state], to: c.state, now }, { note }) ?? c);
  }
  #after(t: Tx, fn: () => void): void {
    openOf(t).afterCommit.push(fn);
  }
  /** Work that waits for somebody outside, once the answer is written. */
  #later(t: Tx, work: () => Promise<void>): void {
    this.#after(t, () => {
      const run = work()
        .catch((e: unknown) => this.#p.log().error('calls.answer', e))
        .finally(() => this.#begun.delete(run));
      this.#begun.add(run);
    });
  }

  // -- Starts and ends

  /** Nothing that was signed before a start is dialled after it. What was dialled is asked after, and never again. */
  start(): void {
    const p = this.#p;
    releaseOrphans(p);
    for (const c of p.store().readTx((r) => callsIn(r, ['signed', 'checked']))) {
      // The look-ups of the last moment may have been paid for.
      const micro = c.lookUps === 0 ? 0 : Math.ceil(c.lookUpsMicro / c.lookUps);
      settleCall(p, c, { micro, units: { number_lookup: 1 }, estimated: true });
      p.store().tx((t) => {
        const note = 'Xinu Bot stopped before anything was dialled.';
        const now = p.clock.now();
        const over = move(
          t,
          c.id,
          { from: ['signed', 'checked'], to: 'failed', now },
          { outcome: 'not_called', note, costMicro: micro },
        );
        if (over !== null) drawCard(p, t, over);
      });
    }
    this.upkeep();
    for (const c of p.store().readTx((r) => callsIn(r, ['dialling', 'connected']))) this.#dialler.go(c.id);
  }

  /** Closes what can no longer be signed, and puts away the cards of calls that have been over for a day. */
  upkeep(): void {
    const p = this.#p;
    p.store().tx((t) => {
      const now = p.clock.now();
      const epoch = epochOf(t);
      for (const c of callsIn(t, ['preparing', 'offered'])) {
        const closes = c.request === null ? null : closesAt(c.request.hours, c.createdAt);
        if (c.epoch !== epoch) closeOpen(p, t, c, 'A backup was put back since. Ask for it again.');
        else if (now >= (c.sheet?.until ?? closes ?? 0))
          closeOpen(p, t, c, 'Its time is over. Ask for it again.');
      }
      const old = t
        .prepare(
          `SELECT c.action_id FROM calls c JOIN cards k ON k.id = c.card_id
           WHERE k.state = 'open' AND c.state IN (SELECT value FROM json_each(?)) AND c.updated_at <= ?`,
        )
        .all([JSON.stringify([...OVER]), now - AFTER_MS]);
      for (const row of old) drawCard(p, t, readCall(t, String(row['action_id'])), { by: null });
      // Ended by a part that knows nothing of cards, as when a value was taken out of the sheet.
      const behind = t
        .prepare(
          `SELECT c.action_id FROM calls c JOIN cards k ON k.id = c.card_id
           WHERE k.state = 'open' AND c.state = 'closed' AND k.body ->> 'step' <> 'over'`,
        )
        .all([]);
      for (const row of behind) drawCard(p, t, readCall(t, String(row['action_id'])), { by: null });
    });
  }

  hangUpAll(): void {
    this.#dialler.hangUpAll();
  }
  /** Whether a call, or what one waits for, is under way. */
  get isBusy(): boolean {
    return this.#dialler.isBusy || this.#begun.size > 0;
  }
  async stop(): Promise<void> {
    await this.#dialler.stop();
    await Promise.allSettled([...this.#begun]);
  }
}
