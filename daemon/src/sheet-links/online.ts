import { sha256Hex } from '@xinu/proto/signing';
import { withDeadline } from '../clock.ts';
import {
  type CloudAccount,
  type CloudFile,
  type CloudFiles,
  type NamedReaders,
  type WhoCanOpen,
  stateIn,
} from '../connections/files/types.ts';
import { findRow, rootOf } from '../connections/rows.ts';
import type { WholeArgs } from '../documents/query/whole.ts';
import type { Whole, Workbooks } from '../documents/reader.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import type { OnlineSheet } from './link.ts';

/** So often a sheet online is asked whether it is another one, whoever follows it. Nobody tells us of a change (R-629). */
const EVERY_MS = 5 * 60_000;
/** After an error, or a service that wants to be left alone, the next question waits twice as long each time. */
const LONGEST_MS = 60 * 60_000;
/** Less than a trigger gives its source, so that a slow service is no fault of the automation. */
const ANSWER_MS = 45_000;

/** What is known of a sheet online by its facts alone. `later`: nobody can say it now, and nothing is wrong with it. */
export type Sight =
  { is: 'there'; file: CloudFile; seen: string } | { is: 'gone' } | { is: 'signed_out' } | { is: 'later' };
/** `written`: nobody else can open it now, and somebody else has written in it since it was read last. */
export type Opened = Exclude<WhoCanOpen, 'only_owner'> | 'written';
/**
 * `whole`: the owner alone could open it, before it was read and after that. `isShared`: or they and the people whom they
 * have signed for, so what stands in it is not only theirs.
 */
export type Taken =
  | { is: 'whole'; got: Whole; isShared: boolean }
  | { is: 'open_to_others'; access: Opened }
  | { is: 'refused'; says: string }
  | { is: 'later' };

interface Turn {
  /** When it is asked again. */
  at: number;
  fails: number;
  sight: Sight | null;
}
export interface OnlineParts {
  store: () => Pick<Store, 'readTx'>;
  clock: Clock;
  /** Null while no account can be connected. */
  cloud: () => Promise<CloudFiles | null>;
  /** For tests. */
  everyMs?: number;
}

const LATER: Sight = { is: 'later' };
const keyOf = (at: OnlineSheet): string => `${at.account}/${at.fileId}`;

/** How the account of a sheet stands. Nothing is asked for that. */
function standing(r: Reader, { id, space }: CloudAccount): 'ok' | 'gone' | 'paused' | 'signed_out' {
  const a = findRow(r, id);
  if (a === null || a.space !== space || a.state === 'removing') return 'gone';
  const root = rootOf(r, a);
  if (root.state === 'removing') return 'gone';
  if (a.paused || root.paused) return 'paused';
  return a.state !== 'ok' || root.state !== 'ok' ? 'signed_out' : 'ok';
}

/** The sheets online that trackers follow, as far as they are asked for at all. It only reads. */
export class OnlineSheets {
  readonly #p: OnlineParts;
  readonly #every: number;
  /** By the sheet, so that two trackers with one sheet ask once. */
  readonly #turns = new Map<string, Turn>();

  constructor(p: OnlineParts) {
    [this.#p, this.#every] = [p, p.everyMs ?? EVERY_MS];
  }

  /** The owner has just said that it is to be followed, so it is asked at once, whichever of its trackers looks first. */
  wake(at: OnlineSheet): void {
    this.#turns.set(keyOf(at), { at: 0, fails: 0, sight: null });
  }

  /** What is known of it, asked for when it is its turn. `until`: when the next turn is. `isNew`: nobody has read it yet. */
  async sight(
    space: string,
    at: OnlineSheet,
    o: { isNew: boolean; signal: AbortSignal },
  ): Promise<{ sight: Sight; until?: number }> {
    const stands = this.#standing(space, at);
    if (stands !== null) return { sight: stands };
    const [key, now] = [keyOf(at), this.#p.clock.now()];
    let turn = this.#turns.get(key);
    if (turn === undefined && !o.isNew) {
      // After a start of the daemon not all of them ask in the same second.
      const share = Number.parseInt(sha256Hex(key).slice(0, 8), 16) / 2 ** 32;
      turn = { at: now + Math.floor(share * this.#every), fails: 0, sight: null };
      this.#turns.set(key, turn);
    }
    // The time of day may have been set back since.
    if (turn !== undefined && turn.at > now && turn.at - now <= Math.max(LONGEST_MS, this.#every))
      return { sight: turn.sight ?? LATER, until: turn.at };
    const sight = await this.ask(space, at, o.signal);
    const until = this.#turns.get(key)?.at;
    return { sight, ...(until === undefined ? {} : { until }) };
  }

  /** The same, asked for now. */
  async ask(space: string, at: OnlineSheet, signal: AbortSignal): Promise<Sight> {
    const cloud = await this.#p.cloud();
    const stands = cloud === null ? LATER : this.#standing(space, at);
    if (cloud === null || stands !== null) return stands ?? LATER;
    const key = keyOf(at);
    const fails = this.#turns.get(key)?.fails ?? 0;
    // Whoever comes while this one waits for its answer asks nothing.
    this.#turns.set(key, { at: this.#p.clock.now() + this.#every, fails, sight: null });
    try {
      const file = await this.#soon(signal, (s) => cloud.meta({ id: at.account, space }, at.fileId, s));
      // A native Google sheet has a Drive version but no head revision id to look up in its writers' history.
      const seen = file.nativeSheet ? `changed ${file.dates.changed}` : stateIn(file);
      return this.#found(key, { is: 'there', file, seen });
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      if (e.code === 'not_found') return this.#found(key, { is: 'gone' });
      return this.#later(at, e, signal);
    }
  }
  #found(key: string, sight: Sight): Sight {
    this.#turns.set(key, { at: this.#p.clock.now() + this.#every, fails: 0, sight });
    return sight;
  }
  /** Nothing came of it. A pause and an end are nobody's fault; of a sign-in that is over its account knows. */
  #later(at: OnlineSheet, e: XinuError, signal: AbortSignal): { is: 'later' } {
    const key = keyOf(at);
    if (signal.aborted || e.code === 'paused') this.#turns.delete(key);
    else {
      const fails = (this.#turns.get(key)?.fails ?? 0) + 1;
      const wait = Math.max(this.#every, Math.min(this.#every * 2 ** fails, LONGEST_MS));
      this.#turns.set(key, { at: this.#p.clock.now() + wait, fails, sight: null });
    }
    return { is: 'later' };
  }
  #standing(space: string, at: OnlineSheet): Sight | null {
    const stands = this.#p.store().readTx((r) => standing(r, { id: at.account, space }));
    return stands === 'ok' ? null : { is: stands === 'paused' ? 'later' : stands };
  }
  /** What takes longer is given up, and nothing of it goes on. */
  async #soon<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const end = new AbortController();
    const late = (): XinuError => new XinuError('timeout', 'the service took too long');
    try {
      return await withDeadline(this.#p.clock, ANSWER_MS, work(AbortSignal.any([signal, end.signal])), late);
    } finally {
      end.abort();
    }
  }

  /** Whether the owner alone can open it. No is also said where nobody can say it. */
  async isShut(space: string, at: OnlineSheet, signal: AbortSignal): Promise<boolean> {
    const cloud = await this.#p.cloud();
    if (cloud === null) return false;
    try {
      const a = { id: at.account, space };
      return (await this.#soon(signal, (s) => cloud.access(a, at.fileId, s))) === 'only_owner';
    } catch (e) {
      if (signal.aborted || !(e instanceof XinuError)) throw e;
      return false;
    }
  }

  /** Everybody who can open it beside the owner. No answer is one of nobody. */
  async named(space: string, at: OnlineSheet, signal: AbortSignal): Promise<NamedReaders> {
    const cloud = await this.#p.cloud();
    if (cloud === null) return 'unknown';
    try {
      const a = { id: at.account, space };
      return await this.#soon(signal, (s) => cloud.people(a, at.fileId, s));
    } catch (e) {
      if (signal.aborted || !(e instanceof XinuError)) throw e;
      return 'unknown';
    }
  }

  /**
   * Its table, if the owner alone can open it, or nobody but `readers` beside them. That is asked before the reading and once
   * more after it, right before something is written. An answer that does not come then counts as a no (R-629).
   */
  async take(
    space: string,
    at: OnlineSheet,
    w: {
      file: CloudFile;
      ask: WholeArgs;
      books: Pick<Workbooks, 'rowsOnline'>;
      /** Those whom the owner has signed for. Null: there are none. */
      readers: readonly string[] | null;
      /** The state in which it was read last. Left out: what was written until now is shown to the owner anyway. */
      since?: string;
      signal: AbortSignal;
    },
  ): Promise<Taken> {
    const { file, ask, books, readers, since, signal } = w;
    const cloud = await this.#p.cloud();
    if (cloud === null) return { is: 'later' };
    const a = { id: at.account, space };
    const access = async (): Promise<WhoCanOpen | 'named'> => {
      if (readers === null) return this.#soon(signal, (s) => cloud.access(a, at.fileId, s));
      const who = await this.#soon(signal, (s) => cloud.people(a, at.fileId, s));
      if (typeof who === 'string') return who === 'open' ? 'shared' : who;
      return who.people.every((x) => readers.includes(x)) ? 'named' : 'shared';
    };
    // Whoever was let in and out again since then is in no list of people any more. What they wrote names them.
    const isWritten = async (): Promise<boolean> => {
      if (since === undefined) return false;
      const who = await this.#soon(signal, (s) => cloud.writers(a, at.fileId, since, s));
      return typeof who === 'string' ? who === 'open' : who.people.some((x) => readers?.includes(x) !== true);
    };
    let got: Whole;
    try {
      const before = await access();
      if (before === 'shared' || before === 'unknown') return { is: 'open_to_others', access: before };
      got = await books.rowsOnline(a, file, ask, signal);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      if (e.code === 'unsupported') return { is: 'refused', says: e.message };
      return this.#later(at, e, signal);
    }
    if ('fault' in got) {
      const { code, message } = got.fault;
      if (code !== 'conflict') return { is: 'refused', says: message };
      return this.#later(at, new XinuError(code, message), signal);
    }
    let after: WhoCanOpen | 'named' = 'unknown';
    let isInLine = false;
    try {
      after = await cloud.telling((w) => (isInLine ||= w !== null), access);
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      // Our own requests of this account stand in line: nobody was asked, so nobody has failed to answer.
      const isUnasked = isInLine && e.code === 'timeout';
      if (signal.aborted || e.code === 'paused' || isUnasked) return this.#later(at, e, signal);
    }
    if (after === 'shared' || after === 'unknown') return { is: 'open_to_others', access: after };
    try {
      if (await isWritten()) return { is: 'open_to_others', access: 'written' };
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      return this.#later(at, e, signal);
    }
    // What stands in it is the owner's, as in a file of a folder that they opened.
    const { origin, labels } = got.known;
    if (readers !== null) return { is: 'whole', got, isShared: true };
    return {
      is: 'whole',
      isShared: false,
      got: { ...got, known: { origin, labels: { ...labels, ownFiles: true } } },
    };
  }
}
