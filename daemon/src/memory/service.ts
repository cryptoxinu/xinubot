import type { Labels } from '@xinu/proto';
import type { HomeRepo } from '../bots/home-repo.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { dayIn } from './dates.ts';
import type { Forgetter } from './forget.ts';
import { staysWithOne } from './files.ts';
import type { Ledger } from './ledger.ts';
import { type JournalLine, journalText } from './notes.ts';
import type { Capture, OwnerWords, Teaching } from './pass/capture.ts';
import type { Result } from './pass/apply.ts';
import type { AnswerSink } from './pass/on-cards.ts';
import { isTombstoned } from './tombstones.ts';
import type { Audience, AudienceCause, Kept, Key, NewFact, OpenLoop, Reader, SpaceContext } from './types.ts';

export type LoopSink = (
  ctx: Pick<SpaceContext, 'space' | 'bot' | 'threadId'>,
  loops: OpenLoop[],
) => Promise<void>;

/** What the other parts of the daemon ask of memory. */
export interface MemoryService {
  /** Reads a message of the owner now, and keeps what matters in it. */
  capture(messageId: string): Promise<Result[]>;
  /** Lines for the bot's journal of today. */
  journal(ctx: SpaceContext, lines: Omit<JournalLine, 'time' | 'space'>[]): Promise<void>;
  /** The origin comes from the code that calls. Whatever stands against the owner's word waits as a proposal. */
  write(f: NewFact): Promise<Kept>;
  /** The same in the transaction of the caller, so that what it goes with holds only together with it. */
  writeIn(t: Tx, f: NewFact): Kept;
  forget(refs: string[], reason: string): Promise<{ tombstoneId: string }>;
  /** The same in the transaction of the caller. The words leave the files once it has ended. */
  forgetIn(t: Tx, refs: string[], reason: string): void;
  /** Whether a text says something that stays with the bot that was told (R-292). */
  isSensitive(r: Reader, text: string): boolean;
  /** Whether what the owner said stays with the one bot whatever speaks for sharing it (R-291). */
  staysWithOne(r: Reader): (said: string) => boolean;
  unforget(tombstoneId: string): Promise<void>;
  audience(refs: string[], a: Audience, cause: AudienceCause): Promise<{ auditId: string }>;
  undoAudience(auditId: string): Promise<{ auditId: string }>;
  kept(threadId: string): Promise<{ text: string; labels: Labels }>;
  /** What only this bot knew of a space, its other bots know from now on; what is sensitive stays in the owner's sheet. */
  share(bot: string, space: string): Promise<{ shared: number; proposed: number }>;
  /** Whether the owner has had this forgotten, so that nobody keeps it a second time. */
  isTombstoned(f: Key & { value: string }): boolean;
  /** In `wire` only, and one of each. */
  onLoops(sink: LoopSink): void;
  /**
   * What teaches is handed over with its place, in the transaction of the audit row, and memory keeps nothing of it.
   * `elsewhere`: the places of a message that were given another home before the pass read it.
   */
  onTeaching(
    sink: (t: Tx, m: Teaching) => void,
    elsewhere?: (r: Reader, messageId: string) => { start: number; end: number }[],
  ): void;
  onOwnerWords(sink: (t: Tx, m: OwnerWords) => void): void;
  /** Answers on cards that are read beside the owner's words: whether the other bots may know them. */
  onAnswers(sink: AnswerSink): void;
}

export interface Listeners {
  loops: LoopSink | null;
  teaching: ((t: Tx, m: Teaching) => void) | null;
  elsewhere: ((r: Reader, messageId: string) => { start: number; end: number }[]) | null;
  ownerWords: ((t: Tx, m: OwnerWords) => void) | null;
  answers: AnswerSink | null;
}

export interface ServiceParts {
  clock: Clock;
  store: () => Store;
  ledger: Ledger;
  capture: () => Capture;
  forgetter: Forgetter;
  /** Does what is left of forgetting, once the transaction of the caller has ended. */
  forgetSoon: () => void;
  home: () => HomeRepo;
  isSensitive: (r: Reader, text: string) => boolean;
  kept: (threadId: string) => { text: string; labels: Labels };
  sinks: Listeners;
}

export class Memory implements MemoryService {
  readonly #p: ServiceParts;
  constructor(p: ServiceParts) {
    this.#p = p;
  }

  capture(messageId: string): Promise<Result[]> {
    return this.#p.capture().message(messageId);
  }
  write(f: NewFact): Promise<Kept> {
    return this.#tx((t) => this.writeIn(t, f));
  }
  writeIn(t: Tx, f: NewFact): Kept {
    return this.#p.ledger.write(t, f);
  }
  forget(refs: string[], reason: string): Promise<{ tombstoneId: string }> {
    return this.#p.forgetter.forget(refs, reason);
  }
  forgetIn(t: Tx, refs: string[], reason: string): void {
    this.#p.forgetter.begin(t, refs, reason);
    this.#p.forgetSoon();
  }
  isSensitive(r: Reader, text: string): boolean {
    return this.#p.isSensitive(r, text);
  }
  staysWithOne(r: Reader): (said: string) => boolean {
    return staysWithOne(r);
  }
  unforget(tombstoneId: string): Promise<void> {
    return this.#p.forgetter.unforget(tombstoneId);
  }
  audience(refs: string[], a: Audience, cause: AudienceCause): Promise<{ auditId: string }> {
    return this.#tx((t) => this.#p.ledger.audience(t, refs, a, cause));
  }
  undoAudience(auditId: string): Promise<{ auditId: string }> {
    return this.#tx((t) => this.#p.ledger.undoAudience(t, auditId));
  }
  kept(threadId: string): Promise<{ text: string; labels: Labels }> {
    return Promise.try(() => this.#p.kept(threadId));
  }
  isTombstoned(f: Key & { value: string }): boolean {
    return this.#p.store().readTx((r) => isTombstoned(r, f));
  }

  share(bot: string, space: string): Promise<{ shared: number; proposed: number }> {
    return this.#tx((t) => {
      const rows = t
        .prepare(
          `SELECT f.id, f.sensitivity FROM facts f WHERE f.scope = ? AND f.valid_to IS NULL
             AND EXISTS (SELECT 1 FROM json_each(f.known_to) k WHERE k.value = ?)`,
        )
        .all([`space:${space}`, bot]);
      // What other bots know beside this one stays with them.
      const only = rows.filter(
        (f) =>
          f['sensitivity'] === 'sensitive' ||
          this.#p.ledger.read(t, String(f['id']))?.knownTo?.every((b) => b === bot) === true,
      );
      if (only.length > 0)
        this.#p.ledger.without(
          t,
          only.map((f) => String(f['id'])),
          bot,
        );
      return { shared: only.filter((f) => f['sensitivity'] === 'normal').length, proposed: 0 };
    });
  }

  async journal(ctx: SpaceContext, lines: Omit<JournalLine, 'time' | 'space'>[]): Promise<void> {
    if (lines.length === 0) return;
    const { bot, space } = ctx;
    if (!ctx.scopes().some((s) => s.scope === `bot:${bot}@${space}` && s.reads.includes('journal')))
      throw new XinuError('policy_blocked', 'this bot is not in this space');
    await this.#tx((t) => {
      const now = this.#p.clock.now();
      const zone = ownerZone(t);
      const path = `bots/${bot}/journal/${dayIn(now, zone)}.md`;
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
      const before = this.#p.home().view(t)?.read(path) ?? '';
      const more = lines.map((l) => journalText({ ...l, time: time.format(now), space })).join('\n');
      this.#p.home().commitIn(t, {
        ...{ verb: 'edit', actor: { kind: 'system', job: 'journal' }, origin: 'system' },
        files: [{ path, text: `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${more}\n` }],
      });
    });
  }

  onLoops(sink: LoopSink): void {
    this.#listen('loops', sink);
  }
  onTeaching(
    sink: (t: Tx, m: Teaching) => void,
    elsewhere?: (r: Reader, messageId: string) => { start: number; end: number }[],
  ): void {
    this.#listen('teaching', sink);
    if (elsewhere !== undefined) this.#listen('elsewhere', elsewhere);
  }
  onOwnerWords(sink: (t: Tx, m: OwnerWords) => void): void {
    this.#listen('ownerWords', sink);
  }
  onAnswers(sink: AnswerSink): void {
    this.#listen('answers', sink);
  }
  #listen<K extends keyof Listeners>(what: K, sink: Listeners[K]): void {
    const { sinks } = this.#p;
    if (sinks[what] !== null) throw new XinuError('conflict', `somebody listens for ${what} already`);
    sinks[what] = sink;
  }

  #tx<T>(fn: (t: Tx) => T): Promise<T> {
    return Promise.try(() => this.#p.store().tx(fn));
  }
}
