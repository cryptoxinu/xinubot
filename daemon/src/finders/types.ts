import type { NoticedAct, NoticedKind, NoticedPrepared, NoticedSource, NoticedState } from './wire.ts';
import type { Labels } from '../engine/types.ts';

export type { NoticedAct, NoticedKind, NoticedSource, NoticedState } from './wire.ts';

/** How near it is: found, its day comes soon, it is the day. */
export type Stage = 'found' | 'soon' | 'due';

export interface Amount {
  minor: number;
  currency: string;
  /** As it was written. */
  text: string;
}
/** What code has read out of the source, each in a field of its own (R-443). Close tests and choices work on these. */
export interface Fields {
  groups?: string[];
  shop?: string;
  repairs?: Repair[];
  /** The person or the sender, as the owner reads it. */
  who?: string;
  /** The switch alone put it away. */
  pausedFrom?: 'found' | 'told';
  /** All that is kept of the owner's response to an old mail. */
  acted?: true;
  /** Their address. */
  handle?: string;
  /** All to whom it was said, where that is more than one. */
  handles?: string[];
  /** Of a mail: the ids by which its service knows it, for a draft in the same thread. */
  threadId?: string;
  messageId?: string;
  /** The day that it is about: `2027-03-05`. */
  day?: string;
  amount?: Amount;
  reference?: string;
  /** The registrable domain of the sender. */
  domain?: string;
  /** Of a parcel. */
  number?: string;
  /** When it was asked or said. */
  askedAt?: number;
  /** Of an answer that closed it: how long the owner took. */
  answeredMs?: number;
  /** When it was last looked for an answer outside of that conversation. Until then nobody is told of it. */
  checkedAt?: number;
  /** A later look retries just this check, behind those that have not been tried yet. */
  failedAt?: number;
  /** The mail became a find late. Check for a receipt or a cancellation before telling it. */
  needsSince?: boolean;
  /** Code saw that it is done: by what. */
  closedBy?: string;
  /** Something came since that may have settled it. It makes no sound any more, and says so. */
  perhaps?: boolean;
  /** Up to this moment it was looked at, and what was written until then has not settled it. */
  openAt?: number;
  /** Digests of the links in the mails of the owner's own there until now: one of a signature comes with each. */
  links?: string[];
  yearly?: boolean;
  /** An identity paper or a payment card runs out, and not any other thing. */
  paper?: 'identity' | 'card';
  /** Nobody the owner has ever written to: rows only, until the owner acts on one (R-443, point 3). */
  isStranger?: boolean;
  /** Of a birthday: they are in touch. */
  isClose?: boolean;
  /** Of a meeting: the first one with somebody there. Its sheet. */
  isFirst?: boolean;
  lines?: string[];
  /** The events that it is about. */
  events?: string[];
  repeat?: { text: string; every: string; at: string };
  record?: string;
  replyAccount?: string;
  proposal?: { start: number; end: number };
}

/** One thing that a finder saw. `key` and `alike` stay here: what is stored are digests of them. */
export interface Candidate {
  kind: NoticedKind;
  space: string;
  /** The thing itself: one subject is one find, however often its source is read. */
  key: string;
  /** Whom or what it is like, for what the owner wants less of. */
  alike: string;
  title: string;
  why: string;
  quote?: string;
  /** When its day begins for the owner, or after which moment a yes is of no use. */
  clock?: number;
  /** Until then it waits and nobody hears of it. */
  showsAt: number;
  endsAt: number;
  fields: Fields;
  from: NoticedSource[];
  accountId?: string;
  labels: Labels;
  /** It says itself that it was told before: a reminder of a bill, or a bill whose day was moved. */
  isAgain?: true;
}

export type Repair = { line: number; label: string } & (
  | { act: 'draft'; account: string; threadId: string; messageId: string }
  | { act: 'hold'; slot: { start: number; end: number } }
  | { act: 'remind'; text: string }
);
export interface Prepared extends NoticedPrepared {
  line?: number;
  /** Of a reminder. */
  slug?: string;
  bot?: string;
  /** Of a hold: `wanted` until the calendar has it, `leaving` until it is out of it again. */
  hold?: {
    state: 'wanted' | 'held' | 'leaving' | 'gone';
    key: string;
    until: number;
    slot?: { start: number; end: number };
    accountId?: string;
    id?: string;
  };
}

export interface Find {
  id: string;
  space: string;
  kind: NoticedKind;
  class: string;
  state: NoticedState;
  stage: Stage;
  /** What it was worth when it was told last, before anything that was learned. */
  worth: number;
  title: string;
  why: string;
  quote: string | null;
  fields: Fields;
  from: NoticedSource[];
  labels: Labels;
  prepared: Prepared[];
  accountId: string | null;
  clock: number | null;
  showsAt: number;
  endsAt: number;
  cardId: string | null;
  toldAt: number | null;
  overAt: number | null;
  createdAt: number;
}
export type Act = NoticedAct;
