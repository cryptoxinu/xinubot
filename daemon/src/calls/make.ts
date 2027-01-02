import { XinuError } from '../errors.ts';
import { type Reader, epochOf, isPaused } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { sameJson } from '../policy/case.ts';
import { isLocalOnly } from '../policy/settings.ts';
import type { Tx } from '../store/index.ts';
import { provedCallback } from './callback.ts';
import { chosenOf } from './choice.ts';
import { drawCard, isShownWhole } from './card.ts';
import { closesAt, faultIn, opensNext } from './hours.ts';
import { type Connected, connected, factsOf, lookAtPage, lookUpLine, requireMonth } from './look.ts';
import { paid } from './money.ts';
import { forbidden } from './numbers.ts';
import { type CallParts, NotCallable } from './parts.ts';
import { sheetFor } from './sheet.ts';
import { isStopped } from './stops.ts';
import { callsIn, insertCall, lastTo, move } from './store.ts';
import { type Call, type CallState, type Request, type Wish, wishOf } from './types.ts';
import { wordsForbid } from './words.ts';

const NOT_YET: readonly CallState[] = ['preparing', 'offered'];

export interface Order {
  wish: Wish;
  /** The owner's own words. */
  ordered: string;
  before?: string;
  /**
   * The newest of their messages that whoever orders this had read before anything was looked up. What they write while it is
   * prepared is newer, and nobody has read it. Undefined: nobody knows it, so they sign.
   */
  heard: number | undefined;
  of: Pick<Call, 'space' | 'bot' | 'runId' | 'threadId' | 'labels'>;
}

/** What can be said without asking anybody. It is said again right before a number is dialled. */
export function requireAllowed(r: Reader, w: Wish, o: { space: string; now: number }): void {
  if (isPaused(r)) throw new XinuError('paused', 'everything is paused');
  if (isLocalOnly(r, o.space))
    throw new NotCallable('this space stays on this Mac, and a call tells others something');
  const why = forbidden(w.number);
  if (why !== null) throw new NotCallable(why, { owners: true });
  const words = wordsForbid(w);
  if (words !== null) throw new NotCallable(words, { owners: true });
  if (isStopped(r, w.number))
    throw new NotCallable('they have said that they do not want to be called by a machine again', {
      owners: true,
    });
  const fault = faultIn(w.hours);
  if (fault !== null) throw new NotCallable(fault);
  if (closesAt(w.hours, o.now) === null)
    throw new NotCallable(`it is closed now, and opens ${opensNext(w.hours, o.now)}`);
}

/** Ends what has not been signed. Nothing of it can be signed afterwards. */
export function closeOpen(p: CallParts, t: Tx, c: Call, note: string, by: string | null = null): Call | null {
  const now = p.clock.now();
  const closed = move(t, c.id, { from: NOT_YET, to: 'closed', now }, { outcome: 'closed', note });
  return closed === null ? null : drawCard(p, t, closed, { by });
}

/** Puts up the sheet of a call that waits for nothing but it. */
function putUp(p: CallParts, t: Tx, c: Call, conn: Connected): Call {
  const now = p.clock.now();
  const callback = provedCallback(t);
  if (c.request === null || callback === null) return drawCard(p, t, c);
  const sheet = sheetFor(
    { id: c.id, request: c.request, looked: c.looked },
    { ...conn, callback, now, says: chosenOf(t).opening },
  );
  const offered = move(t, c.id, { from: ['preparing'], to: 'offered', now }, { sheet, note: null });
  if (offered === null) return c;
  const drawn = drawCard(p, t, offered);
  if (!isShownWhole(t, drawn))
    throw new NotCallable(
      'something on the sheet looks like a secret and is not shown, so it cannot be signed',
    );
  return drawn;
}

/**
 * Looks both proofs up and puts up one sheet, or the question where the owner can be called back. Each look-up is paid
 * for before anything is signed, so it stands on the sheet by itself.
 */
export async function make(p: CallParts, o: Order, signal?: AbortSignal): Promise<Call> {
  const { wish, of } = o;
  const store = p.store();
  store.readTx((r) => requireAllowed(r, wish, { space: of.space, now: p.clock.now() }));
  const conn = await connected(p, signal);
  // Before anything is paid: without a price for each step there is no step.
  const most = conn.rates.most(wish.minutes * 60);
  store.readTx((r) => requireMonth(r, conn.rates.lookUp + most, p.clock.now()));
  const id = p.newId('act');
  const page = await lookAtPage(p, { space: of.space, wish }, signal);
  const line = await paid(
    p.budget().beside(),
    {
      ...{ runId: of.runId, stepId: `call_lookup:${id}`, unit: 'number_lookup' },
      ...{ micro: conn.rates.lookUp, rates: conn.rates },
    },
    () => lookUpLine(p, conn.phone, wish.number, signal),
  );
  return store.tx((t) => {
    const now = p.clock.now();
    requireAllowed(t, wish, { space: of.space, now });
    const last = lastTo(t, of.threadId, wish.business);
    const before = o.before ?? (last !== null && last.diallingAt === undefined ? last.id : undefined);
    for (const c of callsIn(t, NOT_YET))
      if (c.threadId === of.threadId && c.request?.number === wish.number)
        closeOpen(p, t, c, 'A newer sheet has taken its place.');
    const request: Request = {
      ...{ ...wish, ordered: o.ordered, facts: factsOf(wish.page) },
      ...(before === undefined ? {} : { before }),
      ...(o.heard === undefined ? {} : { heard: o.heard }),
    };
    const c = insertCall(
      t,
      {
        ...{ id, space: of.space, bot: of.bot, runId: of.runId, threadId: of.threadId, labels: of.labels },
        ...{ epoch: epochOf(t), request, looked: [page, line], lookUpsMicro: conn.rates.lookUp },
      },
      now,
    );
    return putUp(p, t, c, conn);
  });
}

/** Whether the same is open already in this run, so that a repeat looks nothing up and changes nothing. */
export const openFor = (r: Reader, runId: string, w: Wish): Call | undefined =>
  callsIn(r, NOT_YET).find((c) => {
    return c.runId === runId && c.request !== null && sameJson(wishOf(c.request), w);
  });

/** So long after the owner's words a call still goes by them, once what it waited for is there. */
const ORDER_HOLDS_MS = 60 * 60_000;
export const newestWord = (r: Reader, threadId: string): number =>
  Number(
    r
      .prepare("SELECT ifnull(max(n), 0) AS n FROM messages WHERE thread_id = ? AND role = 'owner'")
      .get([threadId])?.['n'] ?? 0,
  );
/**
 * The newest message of the owner that this run has read. A run takes a message in the moment in which it asks a model with
 * it, so one that came while the model answered or a tool worked is not among them.
 */
export const readWord = (
  r: Reader,
  { id, rootId, threadId }: Pick<Run, 'id' | 'rootId' | 'threadId'>,
): number =>
  Number(
    r
      .prepare(
        "SELECT ifnull(max(n), 0) AS n FROM messages WHERE thread_id = ? AND role = 'owner' AND run_id IN (?, ?)",
      )
      .get([threadId, id, rootId])?.['n'] ?? 0,
  );
/**
 * The owner has said something in this chat that whoever put up the call had not read. Whether they still mean it, only they
 * know. It goes by the number of a message, as the clock can be put back. Where nobody knows it, they sign.
 */
export const hasSpokenSince = (
  r: Reader,
  { request, threadId }: Pick<Call, 'request' | 'threadId'>,
): boolean => request?.heard === undefined || newestWord(r, threadId) > request.heard;

/**
 * Goes on with every call that waited for the number at which the owner is reached. `goes` dials what they had ordered whole
 * before that; anything else has its sheet now.
 */
export async function goOn(p: CallParts, goes: (id: string) => Promise<boolean>): Promise<void> {
  const store = p.store();
  const waiting = store.readTx((r) => callsIn(r, ['preparing']));
  if (waiting.length === 0) return;
  const conn = await connected(p).catch((e: unknown) => (e instanceof Error ? e : new Error('failed')));
  for (const c of waiting) {
    try {
      if (conn instanceof Error) throw conn;
      const isFresh = store.tx((t) => {
        const now = p.clock.now();
        if (c.request !== null) requireAllowed(t, c.request, { space: c.space, now });
        const { state } = putUp(p, t, c, conn);
        return state === 'offered' && now - c.createdAt < ORDER_HOLDS_MS && !hasSpokenSince(t, c);
      });
      // Without it the sheet stands there, and they sign it.
      if (isFresh) await goes(c.id).catch((e: unknown) => p.log().error('calls.go_on', e));
    } catch (e) {
      store.tx((t) => closeOpen(p, t, c, whyOf(e)));
    }
  }
}

/** In words for the owner. */
export function whyOf(e: unknown): string {
  if (e instanceof NotCallable) return sentence(e.why);
  if (!(e instanceof XinuError)) return 'Something went wrong here.';
  const KNOWN: Partial<Record<XinuError['code'], string>> = {
    price_unknown: 'There is no price for a part of this call, so nothing is called.',
    out_of_budget: 'It would go over what may be spent.',
    paused: 'Everything is paused.',
  };
  return KNOWN[e.code] ?? 'Something went wrong here.';
}
const sentence = (s: string): string =>
  `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;
