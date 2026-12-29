import type { Labels, Origin } from '@xinu/proto';
import type { Tx } from '../store/index.ts';

export type FactKind = 'fact' | 'decision' | 'promise' | 'preference';
export type RecallKind = FactKind | 'note' | 'journal' | 'round' | 'document';
export type KnownBy = 'rule' | 'owner' | 'told_again' | 'asked' | 'removed';

/** Which key a fact has: at most one is in force for each. */
export interface Key {
  scope: string;
  subject: string;
  predicate: string;
}
export interface Fact extends Key {
  n: number;
  id: string;
  kind: FactKind;
  /** Empty only for the scope `owner`. */
  space: string | null;
  value: string;
  reason: string | null;
  /** A day, of a promise. */
  due: string | null;
  open: boolean | null;
  validFrom: number;
  validTo: number | null;
  supersededBy: string | null;
  origin: Origin;
  labels: Labels;
  sensitive: boolean;
  /** The bots of the space that are shown it; null: every one. Read only for a space scope. */
  knownTo: string[] | null;
  knownBy: KnownBy;
  unsure: boolean;
  vaultRef: string | null;
  source: string | null;
  confidence: number;
  createdAt: number;
}

/** What code hands over to be kept. Where it belongs and who knows it is decided before. */
export interface NewFact extends Key {
  kind: FactKind;
  space: string | null;
  value: string;
  reason?: string;
  due?: string;
  validFrom: number;
  /** When the owner said it, where they gave another day as the one since which it is so. */
  saidAt?: number;
  /** Stated as over already: history, which leaves the row in force alone. */
  validTo?: number;
  origin: Origin;
  labels: Labels;
  sensitive: boolean;
  knownTo: string[] | null;
  knownBy: KnownBy;
  unsure: boolean;
  vaultRef?: string;
  /** The message, proposal or change that it comes from. */
  source: string;
  runId?: string;
  /** The row whose place it takes. No other row of the owner ends by it. */
  instead?: string;
  /** Rows that may not hold beside it. They stay, and recall gives them together until that is settled. */
  beside?: readonly string[];
  /** The day from which it holds in their place, where the owner said that it does not yet. */
  from?: string;
  /** The owner said that it comes beside what is known: no row stands against it. */
  alone?: true;
  /** A promise that the bot made, word for word in its own message: a row of its own, although no owner said it. */
  direct?: true;
}
export interface Kept {
  status: 'applied' | 'queued' | 'duplicate';
  id: string;
  /** The row whose place it took. */
  replaced?: string;
}

export interface MemoryScope {
  scope: string;
  reads: ('fact' | 'note' | 'journal')[];
}
/** What memory needs of the space of a run (L11). */
export interface SpaceContext {
  readonly space: string;
  readonly bot: string;
  readonly threadId: string;
  /** Of a run that another bot asked for: that bot. */
  readonly askedBy: string | null;
  scopes(): MemoryScope[];
  /** Sources of documents in these scopes that this run may not read all the same. */
  withheld(): string[];
}

export type Audience = { to: 'bot'; bot: string } | { to: 'all' };
export type AudienceCause = 'owner' | 'told_again' | 'asked' | 'removed';

export interface RecallQuery {
  ctx: SpaceContext;
  text: string;
  /** The end of the bot's last message. */
  previous?: string;
  asOf?: number;
  limit: number;
  maxTokens: number;
  kinds?: RecallKind[];
  purpose: 'auto' | 'tool';
  /** Also what was said to an earlier assistant (R-518): only where the owner asks about the past. */
  past?: true;
  /** A run that another bot started: only what both may read. */
  onBehalfOf?: string;
  /** The owner's own typed or spoken words of an attended turn. */
  ownWords?: { text: string; untrusted: boolean };
}
export interface RecallItem {
  /** A `fct_`, `chk_` or `msg_` id. */
  ref: string;
  kind: RecallKind;
  subject?: string;
  predicate?: string;
  value: string;
  reason?: string;
  /** The day a promise is for. */
  due?: string;
  /** Of a note or a document. */
  heading?: string;
  scope: string;
  validFrom: number;
  validTo?: number;
  origin: Origin;
  labels: Labels;
  score: number;
  sensitivity: 'normal' | 'sensitive';
  sourceId: string;
  knownTo: string[] | null;
  unsure?: true;
  vaultRef?: string;
  /** A row that this bot may not read now: the line names who holds it and has no value. */
  heldBy?: string;
  /** Of a document whose text was not taken in whole. */
  partial?: true;
  unsettled?: Unsettled;
  /** What it took the place of, the newest first. */
  earlier?: Side[];
}
/** One of several rows that speak of the same thing. */
export interface Side {
  /** Empty for what waits for the owner and is no row yet. */
  ref: string;
  /** Where it is another than that of the item. */
  predicate?: string;
  value: string;
  /** When the owner said it, and the sentence, where this bot heard it. */
  said: number;
  words?: string;
  /** The day from which it holds. */
  from?: string;
  /** When it ended. */
  until?: number;
}
/** Nobody has said which of these holds, so none of them is a certain fact. */
export interface Unsettled {
  /** The owner was asked: on a card that is open; once more in the talk, as it was closed without an answer; or both. */
  cardId?: string;
  asks?: 'card' | 'talk' | 'no';
  /** What was said, the newest first. Fewer than two: it may be over, or changed to what this bot may not know. */
  sides: Side[];
  /** So many more were said and are not among these. */
  more?: number;
}
export interface Retriever {
  search(q: RecallQuery): Promise<RecallItem[]>;
}

/** 384 whole numbers for each text. It throws when it is not there. */
export interface Embedder {
  embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]>;
  /** A question may come soon. */
  wake(): void;
  /** The number of the pinned model file in force. */
  readonly model: number;
}
export const DIMENSIONS = 384;

/** Something that somebody said they would do, for the part that keeps tasks. The same `ref` can come twice. */
export interface OpenLoop {
  ref: string;
  by: 'owner' | 'bot';
  text: string;
  /** A day. */
  due?: string;
  sourceId: string;
}

export type Reader = Pick<Tx, 'prepare'>;
