import type { CallFacts, CallHours, CallOutcome, CallSheet, Labels, OwnerSigned } from '@xinu/proto';
import type { ByOrder } from './ordered.ts';

export type CallState =
  | 'preparing'
  | 'offered'
  | 'signed'
  | 'checked'
  | 'dialling'
  | 'connected'
  | 'done'
  | 'failed'
  | 'unknown'
  | 'closed';
export const OVER: ReadonlySet<CallState> = new Set(['done', 'failed', 'unknown', 'closed']);
/** Signed, and not known how it ended. */
export const UNDER_WAY: ReadonlySet<CallState> = new Set(['signed', 'checked', 'dialling', 'connected']);

/** What a bot asks for. */
export interface Wish {
  business: string;
  number: string;
  /** The business's own page, which has the number and the hours. */
  page: string;
  about: CallSheet['about'];
  asks: string;
  /** The first sentence, as the owner would say it. */
  opens?: string;
  tells: string[];
  mayAgree: string[];
  hours: CallHours;
  minutes: number;
}
/** What the row keeps of it: the owner's words that ordered it, what the look-ups found, and the call before it. */
export interface Request extends Wish {
  ordered: string;
  facts: CallFacts;
  /** The call that this one takes the place of: its sheet is compared with the new one. */
  before?: string;
  /**
   * The number of the owner's newest message in the chat as it was put up, and then as it was let through. A row from before
   * has none.
   */
  heard?: number;
}
/** What the bot asked for, without what the row keeps beside it. */
export const wishOf = (q: Request): Wish => ({
  ...{ business: q.business, number: q.number, page: q.page, about: q.about, asks: q.asks },
  ...(q.opens === undefined ? {} : { opens: q.opens }),
  ...{ tells: q.tells, mayAgree: q.mayAgree, hours: q.hours, minutes: q.minutes },
});
/** One look-up. The digest is that of the facts that it found, so two of them can be compared and a page can not be. */
export interface Looked {
  kind: 'page' | 'line';
  source: string;
  at: number;
  digest: string;
}

export interface Call {
  id: string;
  space: string;
  bot: string;
  runId: string;
  threadId: string;
  cardId?: string;
  state: CallState;
  epoch: number;
  /** Null when a purge has taken the words. */
  request: Request | null;
  sheet: CallSheet | null;
  /** The signature on the sheet, or the order in an open app that covers all of it. */
  authority: OwnerSigned | ByOrder | null;
  /** Before the sheet and before dialling. */
  looked: Looked[];
  signedAt?: number;
  diallingAt?: number;
  serviceId?: string;
  reservationId?: string;
  outcome?: CallOutcome;
  seconds?: number;
  costMicro?: number;
  lookUps: number;
  lookUpsMicro: number;
  note?: string;
  labels: Labels;
  createdAt: number;
}
