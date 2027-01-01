import type {
  CallText,
  CallsChoice,
  CallsNumber,
  CallsView,
  OwnerSigned,
  PhoneLineSheet,
  PhoneLineWish,
} from '@xinu/proto';
import { noticeThread } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { CallContext } from '../ports.ts';
import { type Tx, openOf } from '../store/index.ts';
import { askedCallback, forgetAsked, provedCallback } from './callback.ts';
import { choose, chosenOf } from './choice.ts';
import { connected, serviceOf } from './look.ts';
import { whyOf } from './make.ts';
import { spentInMonth } from './month.ts';
import { forbidden, plainNumber } from './numbers.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { beginReach, endReach, reachMicro, sendReach } from './reach.ts';
import { answeringOn, endSheet, lastSheet, lineOn, offer, signSheet } from './sheets.ts';
import { quietRun } from './talk/lines.ts';
import { textOf } from './talk/live.ts';
import { openingFor } from './talk/words.ts';

/** What the page says of calendars for appointments. */
export type Calendars = (r: Reader) => CallsView['calendars'];

const refuse = (code: 'invalid_argument' | 'conflict', why: string): never => {
  throw new XinuError(code, why);
};
/** So that whoever prepares something outside a transaction is told in words what was wrong with it. */
export const inWords = (e: unknown): never => {
  if (e instanceof NotCallable || e instanceof XinuError) return refuse('conflict', whyOf(e));
  throw e;
};

/** The page of calls: the phone service, where the owner is reached, and what they have chosen. */
export class CallsPage {
  readonly #p: CallParts;
  readonly #calendars: Calendars;
  readonly #lineChanged: () => void;
  readonly #goOn: () => Promise<void>;
  /** What went wrong with the last code, until the next one is asked for. */
  #problem: string | null = null;
  readonly #begun = new Set<Promise<void>>();

  /** `lineChanged`: a phone service was signed for, or is not any more. `goOn`: what a call waits for is there. */
  constructor(p: CallParts, o: { calendars: Calendars; lineChanged: () => void; goOn: () => Promise<void> }) {
    this.#p = p;
    this.#calendars = o.calendars;
    this.#lineChanged = o.lineChanged;
    this.#goOn = o.goOn;
  }

  view(r: Reader): CallsView {
    const { phone, clock } = this.#p;
    const now = clock.now();
    const { keepText, takes, opening, voice } = chosenOf(r);
    const [line, answering] = [lastSheet(r, 'line'), lastSheet(r, 'answering')];
    const isOn = phone !== null && line?.state === 'on';
    const canAnswer = isOn && this.#p.canAnswer;
    const [me, asked] = [provedCallback(r), askedCallback(r, now)];
    return {
      ...{ canCall: isOn, canAnswer, keepsText: keepText, takes, opening, voice },
      ...{ lines: phone?.line.accounts(r) ?? [], voices: phone?.voice.ready(r) ?? [] },
      ...(line === null || line.state === 'offered'
        ? {}
        : {
            line: {
              ...{ sheet: line.sheet, state: line.state },
              ...(line.problem === null ? {} : { problem: line.problem }),
            },
          }),
      answers: canAnswer && answeringOn(r) !== null,
      ...(!canAnswer || answering === null ? {} : { sheet: answering.sheet }),
      ...(me === null ? {} : { name: me.name, number: me.number }),
      ...(asked === null ? {} : { asked: asked.number }),
      ...(this.#problem === null ? {} : { problem: this.#problem.slice(0, 300) }),
      ...{ calendars: !this.#p.canAnswer ? [] : this.#calendars(r), spentMicro: spentInMonth(r, now).all },
    };
  }

  choose(t: Tx, { keepText, takes, opening, voice }: CallsChoice): CallsView {
    const change = {
      ...(keepText === undefined ? {} : { keepText }),
      ...(takes === undefined ? {} : { takes }),
      ...(opening === undefined ? {} : { opening }),
      ...(voice === undefined ? {} : { voice }),
    };
    const all: unknown[] = Object.values(change);
    if (all.includes('unknown')) return refuse('invalid_argument', 'there is no such choice');
    const { phone } = this.#p;
    if (voice !== undefined && phone !== null && !phone.voice.ready(t).includes(voice))
      return refuse('conflict', 'this voice has no key yet');
    choose(t, change, this.#p.clock.now());
    return this.view(t);
  }

  // -- Where the owner is reached, without a call that waits for it

  number(t: Tx, a: CallsNumber): CallsView {
    if (this.#p.phone === null || lineOn(t) === null)
      return refuse('conflict', 'connect a phone service first: the code comes through it');
    const now = this.#p.clock.now();
    this.#problem = null;
    if (a.code !== undefined) {
      this.#problem = endReach(t, a.code, now);
      if (this.#problem === null) this.#later(t, this.#goOn);
      return this.view(t);
    }
    if (a.name === undefined || a.number === undefined)
      return refuse('invalid_argument', 'give a name and a number, or the code');
    const begun = beginReach(t, { name: a.name, number: a.number }, now);
    if ('why' in begun) return refuse(begun.isLate ? 'conflict' : 'invalid_argument', begun.why);
    const threadId = noticeThread(t);
    if (threadId === null) return refuse('conflict', 'there is no chat yet');
    const { callback, code } = begun;
    this.#later(t, () => this.#send({ threadId, number: callback.number, code }));
    return this.view(t);
  }
  async #send({ threadId, number, code }: { threadId: string; number: string; code: string }): Promise<void> {
    const p = this.#p;
    try {
      const { phone, rates } = await connected(p);
      const run = { threadId, newId: p.newId, now: p.clock.now() };
      const runId = p
        .store()
        .tx((t) => quietRun(t, { ...run, mostMicro: reachMicro(rates), attended: true }));
      await sendReach(p, { phone, rates, runId, of: 'page', number, code });
    } catch (e) {
      this.#problem = `The code could not be sent. ${whyOf(e)}`;
      this.#p.store().tx(forgetAsked);
    }
  }

  // -- The phone service

  /** Asks the service what it is, before its sheet can be written. Nothing is bought or changed there. */
  async offerLine(w: PhoneLineWish): Promise<PhoneLineSheet> {
    const p = this.#p;
    const { phone } = p;
    if (phone === null) return refuse('conflict', 'no phone service can be connected yet');
    if (
      !p
        .store()
        .readTx((r) => phone.line.accounts(r))
        .some((a) => a.accountId === w.accountId)
    )
      return refuse('conflict', 'this phone service is not connected');
    const number = plainNumber(w.number);
    const why = forbidden(w.number);
    if (why !== null || number === null) return refuse('invalid_argument', why ?? 'this is no whole number');
    if (w.monthMicro <= 0) return refuse('invalid_argument', 'say how much calls may cost in a month');
    const { service } = await serviceOf(p, phone, { accountId: w.accountId }).catch(inWords);
    if (service.numbers?.includes(number) === false)
      return refuse('conflict', 'this number is not one of yours at the phone service');
    return p.store().readTx((r) => {
      const me = provedCallback(r) ?? { name: '[your name]', number: '[your number]' };
      return {
        service: { accountId: service.accountId, generation: service.generation },
        ...{ provider: 'telnyx' as const, number, monthMicro: w.monthMicro },
        opening: openingFor(me, "I'd like to book a table for two.", chosenOf(r).opening),
        ...(service.rules === null ? {} : { rules: service.rules }),
      };
    });
  }
  putLine(t: Tx, sheet: PhoneLineSheet): { sheet: PhoneLineSheet } {
    offer(t, 'line', sheet, this.#p.clock.now());
    return { sheet };
  }
  signLine(t: Tx, authority: OwnerSigned, c: CallContext): CallsView {
    const { signed } = c;
    if (signed?.kind !== 'phone_line')
      return refuse('invalid_argument', 'this is no signature for a phone service');
    signSheet(t, 'line', { signed: signed.sheet, authority, now: this.#p.clock.now() });
    // What was signed for the service before was signed for its number and its prices.
    endSheet(t, 'answering', 'off');
    openOf(t).afterCommit.push(this.#lineChanged);
    this.#later(t, this.#goOn);
    return this.view(t);
  }
  lineOff(t: Tx): CallsView {
    endSheet(t, 'answering', 'off');
    endSheet(t, 'line', 'off');
    openOf(t).afterCommit.push(this.#lineChanged);
    return this.view(t);
  }

  text(r: Reader, callId: string, o: { after: number; deviceId: string }): CallText {
    return textOf(r, callId, o);
  }

  #later(t: Tx, work: () => Promise<void>): void {
    openOf(t).afterCommit.push(() => {
      const run = work()
        .catch((e: unknown) => this.#p.log().error('calls.page', e))
        .finally(() => this.#begun.delete(run));
      this.#begun.add(run);
    });
  }
  /** Whether the owner is being rung for the code of their number. */
  get isBusy(): boolean {
    return this.#begun.size > 0;
  }
  async stop(): Promise<void> {
    await Promise.allSettled([...this.#begun]);
  }
}
