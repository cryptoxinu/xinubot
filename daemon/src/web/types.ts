import type { Audience } from '../engine/automation-visibility.ts';

export type Freshness = 'day' | 'week' | 'month' | 'year';
export interface SearchOpts {
  maxResults: number;
  freshness?: Freshness;
  runId: string;
  stepId: string;
  signal: AbortSignal;
  /** Of a search of X alone. Dates are `YYYY-MM-DD`, both included. */
  x?: { from?: string[]; since?: string; until?: string };
}
export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
  publishedAt?: string;
  provider: string;
  rank: number;
}
export interface XPost {
  url: string;
  author: string;
  text: string;
  at?: string;
}
/** 07-contracts, section 7. */
export interface SearchProvider {
  name: string;
  costClass: 'free' | 'paid';
  search(q: string, o: SearchOpts): Promise<SearchResult[]>;
}

/** `ref` is `s1`, `s2` and so on, for each run. */
export interface Citation {
  ref: string;
  url: string;
  title: string;
  retrievedAt: number;
}

export type RungNo = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export interface Try {
  rung: RungNo;
  provider: string;
  outcome: 'answered' | 'empty' | 'failed' | 'denied' | 'skipped';
  reason?: string;
  until?: number;
}
/** What the question goes to: a tool of the bot that reads the account, or nobody. */
export type AccountAnswer = { state: 'use_tool'; tool: string } | { state: 'refused'; reason: string };

export interface Question {
  runId: string;
  space: string;
  kind: 'web' | 'x';
  /** As it is sent: checked and cut. */
  query: string;
  /** The words of the question as they were asked, by which its tries are counted. */
  words: string;
  opts: SearchOpts;
}
/** `audience`: whose kept answers it may have, and who may have its own. */
export type Asked = Question & { audience: Audience };
export type Found = SearchResult[] | XPost[];
/** Why a way is not taken for this question. */
export interface Skip {
  skip: string;
  until?: number;
}
export interface Rung {
  n: RungNo;
  name: string;
  /** False, or why not, when it is not to be asked. Nothing leaves this Mac for the answer. */
  offers(q: Question): boolean | Skip | Promise<boolean | Skip>;
  /** Calls `leaving` right before the request leaves: from then on it counts as a try. It throws when none is left. */
  attempt(q: Question, leaving: () => void): Promise<Found>;
  /** The account of the owner's that it would ask as. What it finds is private then, and kept for nobody else. */
  accountFor?(q: Question): string | null;
}
export interface Answer {
  found: Found;
  answeredBy: string | null;
  cached: boolean;
  tries: Try[];
  retrievedAt: number;
  /** It was found where the owner is signed in with this account. */
  account?: string;
}
export interface Ladder {
  /** L17 registers rungs 5 to 7. */
  register(r: Rung): void;
  ask(q: Asked): Promise<Answer>;
}

export type Outcome = 'ok' | 'payment' | 'rate_limit' | 'auth' | 'server' | 'timeout';
/** Thrown by a provider or a reader. The breaker goes by `outcome`, which comes from a status and never from a body. */
export class SourceFailure extends Error {
  readonly outcome: Exclude<Outcome, 'ok'> | null;
  readonly retryAfterMs: number | undefined;
  /** For the list of tries. Words of ours. */
  readonly reason: string;

  constructor(outcome: Exclude<Outcome, 'ok'> | null, reason: string, retryAfterMs?: number) {
    super(reason);
    this.name = 'SourceFailure';
    this.outcome = outcome;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}
/** Thrown when nothing was sent after all: the way counts as skipped and not as a try. */
export class NotAsked extends Error {
  readonly why: Skip;

  constructor(why: Skip) {
    super(why.skip);
    this.name = 'NotAsked';
    this.why = why;
  }
}
