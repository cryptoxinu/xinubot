import { randomUUID } from 'node:crypto';
import type { MessageBlock } from '@xinu/proto';
import { hasGoneOn } from '../engine/again.ts';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { findRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { EventRow, SqlDriver, Tx } from '../store/index.ts';
import type { Known } from '../vault/holding.ts';
import type { Intake, Taken } from '../vault/intake.ts';
import {
  type Source,
  allHeld,
  asTold,
  askedSince,
  isMoved,
  moved,
  noteSeen,
  noteTakes,
  putBack,
  sourceId,
  throwAway,
  writeItems,
} from '../vault/items.ts';
import type { Pending, Settled } from '../vault/late.ts';
import { tellReplaced } from '../vault/replaced.ts';
import { readSaid, repeatedSince, textsOf, writeSaid } from '../vault/source.ts';
import type { Held, WithdrawParts } from '../vault/withdraw-files.ts';
import type { By, Job } from '../vault/withdraw-job.ts';
import type { Rewritten } from '../vault/withdraw-slowly.ts';
import { type Looked, type Plan, Withdrawals, type Withdrawn, type Words } from '../vault/withdraw.ts';
import { Cleaning } from './cleaning.ts';
import { gaveUp } from './gave-up.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

export interface Caught {
  /** The names that stand in the message now. */
  standIns: string[];
  /** So often the words stand elsewhere in the space, where they can be ordinary ones and were left. */
  left: number;
}
/** Whose words they are, where they stand, and who may have read them there. */
export type Whose = Omit<Words, 'swaps' | 'others' | 'isInQuestion'>;
const REASONS: Readonly<Record<By, string>> = {
  ...{ model: 'caught', reader: 'reader', intake: 'taken', owner: 'saved' },
};
export interface CatchInput {
  threadId: string;
  /** Without it, the newest message of the owner that says the words. */
  messageId?: string;
  quote: string;
  op: string;
}

const TRIES = 5;
/** After this time no run begins with a message by itself: the owner has gone on. The next one reads it as it is now. */
const GOES_ON_MS = 10 * 60_000;
/** So many messages of the owner are looked through for a quote that names none. */
const MESSAGES_BACK = 50;

FAULT: defineFaultPoints('catch', ['catch.before_commit', 'catch.after_commit']);

/** Counted apart, so that everybody can see how often each step was needed (rule 33). */
export interface CatchCounts {
  caught: number;
  refused: number;
}

/**
 * What is found after a message was stored: by the reader when it was slow, and by the model that answers. The value
 * goes into the vault, and out of all that was made of the message meanwhile (R-312, step 5; SEC-101).
 */
export class LateWords {
  readonly #h: () => Host;
  readonly #intake: Intake;
  readonly #withdrawals: Withdrawals;
  /** What is too much for the transaction of a message. */
  readonly #cleaning: Cleaning;
  readonly #count: CatchCounts = { caught: 0, refused: 0 };

  constructor(o: { host: () => Host; intake: Intake }) {
    this.#h = o.host;
    this.#intake = o.intake;
    const parts: WithdrawParts = {
      store: () => o.host().store,
      blobs: () => o.host().port('blobs'),
      actions: () => o.host().port('actionPurge'),
      redactor: () => o.host().port('redactor'),
      indexer: () => o.host().optional('indexer'),
      clock: () => o.host().clock,
      purger: () => o.host().port('purger'),
    };
    this.#withdrawals = new Withdrawals(parts);
    this.#cleaning = new Cleaning({
      ...{ host: o.host, parts, withdrawals: this.#withdrawals },
      write: (t, one) => this.#writeOld(t, one),
      tell: (t, done, job) => this.#tell(t, done, job),
    });
  }

  /** Before any run goes on: the words that the last daemon was still taking out are kept from it. */
  wake(): void {
    this.#cleaning.wake();
  }
  stop(): void {
    this.#cleaning.stop();
  }

  get counts(): Readonly<CatchCounts> {
    return this.#count;
  }
  saw(events: readonly EventRow[]): void {
    this.#withdrawals.saw(events);
  }

  /**
   * For a message that is on its way into the store, or that the owner saves: what goes out of everything else that this
   * daemon keeps of the space (R-545). `look` is called before the values are sealed, and `plan` before the transaction.
   */
  look(o: Whose, values: Parameters<Withdrawals['look']>[1]): Promise<Looked> {
    return this.#withdrawals.look(o, values);
  }
  plan(o: Whose, looked: Looked, taken: Taken): Promise<Plan> {
    const others = taken.others.map((x) => x.source);
    return this.#withdrawals.plan({ ...o, swaps: taken.values, others }, looked);
  }
  /** In the transaction that stores what was taken, after it is stored. */
  carryOut(t: Tx, plan: Plan, source: Source, taken: Taken, by: By): void {
    if (plan.slowly !== null) {
      const { held, words } = plan.slowly;
      return this.#later(t, held, { words, source, by }, taken);
    }
    this.#write(t, taken.others);
    const done = plan.apply(t);
    if (done !== null) this.#tell(t, done, { ...{ source, by }, values: taken.values, sealed: taken.items });
    plan.done();
  }

  /** The message is stored, and what else has the values follows behind it. */
  #later(
    t: Tx,
    held: Held,
    { words, source, by }: { words: Words; source: Source; by: By },
    { values, items, others }: Pick<Taken, 'values' | 'items' | 'others'>,
  ): void {
    const { threadId, space, since, was, isInQuestion } = words;
    const job: Job = {
      ...{ tombstone: held.tombstone, threadId, space, source, by, values: [...values], was: [...was] },
      ...{ since: since === Infinity ? null : since, from: null, threads: [], actions: [] },
      ...(isInQuestion === true ? { isInQuestion } : {}),
      sealed: items.map(({ item, how }) => ({ item, how })),
      said: [source, ...others.map((o) => o.source)],
      ...{ seqs: [], reworded: [], stays: [], chats: [] },
    };
    this.#cleaning.add(t, job, others, held);
  }

  /** In the transaction that stores what was taken: waits for the reader and puts right what it says. */
  follow(source: Source, { late, holds, repeats }: Taken): void {
    const still = (holds?.words ?? []).map((words): Known => ({ words, is: null }));
    const end = holds === undefined ? undefined : this.#intake.holding.begin(holds.space, holds.words);
    if (late === undefined && repeats === undefined) return end?.(still);
    this.#settle(source, { pending: late, repeats })
      .then((known) => end?.(known))
      .catch((e: unknown) => {
        // What is held back stays in the vault, and the owner can put it back at any time.
        this.#h().log.error('vault.late', e, { source: sourceId(source) });
        end?.(still);
      });
  }
  /** What the last daemon left held back, as it ended before the reader had answered, or as nobody could read. */
  async resume(): Promise<void> {
    const { store } = this.#h();
    this.#cleaning.resume();
    /** What the earlier ones of a space said, for a later one that repeats it. */
    const known = new Map<string, Known[]>();
    for (const source of store.readTx(allHeld)) {
      const space = store.readTx((r) => readSaid(r, source))?.space ?? '';
      const before = known.get(space) ?? [];
      try {
        const more = await this.#settle(source, { repeats: () => Promise.resolve(before) });
        known.set(space, [...before, ...more]);
      } catch (e) {
        this.#h().log.error('vault.late', e, { source: sourceId(source) });
      }
    }
  }

  /** Gives what the words that were held turned out to be. */
  async #settle(
    source: Source,
    o: { pending?: Pending | undefined; repeats?: Taken['repeats'] },
  ): Promise<Known[]> {
    const op = randomUUID();
    const before = (await o.repeats?.()) ?? [];
    for (let n = 1; ; n++) {
      const { todo, known } = await this.#intake.late.settled(op, source, { pending: o.pending, before });
      if (todo === null) return known;
      try {
        // The owner has put something back meanwhile, or a purge was here: then it is worked out again on what stands there.
        if ((await this.#put(todo, 'reader')) !== null) return known;
        if (n >= TRIES) throw changed();
      } catch (e) {
        if (!isMoved(e) || n >= TRIES) throw e;
      }
    }
  }

  /** `vault_catch`: words that stand in a message of the owner in this thread, word for word (rule 29). */
  async catch(c: CatchInput): Promise<Caught> {
    try {
      const caught = await this.#catch(c);
      this.#count.caught += 1;
      return caught;
    } catch (e) {
      this.#count.refused += 1;
      throw e;
    }
  }
  async #catch({ threadId, messageId, quote, op }: CatchInput): Promise<Caught> {
    const { store } = this.#h();
    for (let n = 1; ; n++) {
      const said = store.readTx((r) => readSaid(r, ownersWith(r, threadId, messageId, quote)));
      const done = said === null ? null : await this.#intake.late.caught(op, said, quote);
      if (done === null) throw notThere();
      try {
        const put = await this.#put(done, 'model');
        if (put === null) throw changed();
        return { standIns: [...new Set(done.values.map((o) => o.standIn))], left: put.left };
      } catch (e) {
        if (!isMoved(e) || n === TRIES) throw e;
      }
    }
  }

  /** Null: what was said is another text by now, and nothing was done. */
  async #put(s: Settled, by: 'reader' | 'model'): Promise<{ left: number } | null> {
    const { store, clock } = this.#h();
    const audit = this.#h().port('audit');
    const { source, values } = s;
    const said = store.readTx((r) => readSaid(r, source));
    if (said === null) return this.#dropped(s);
    const { threadId, space, at, stranger } = said;
    const since = store.readTx((r) => repeatedSince(r, said));
    const first = (t: Tx, isLong: boolean): { runId: string | null } | null => {
      if (JSON.stringify(readSaid(t, source)?.blocks) !== s.stored) return null;
      if (!s.isStill(t)) moved();
      // Whose device it is can have been answered since the message came.
      const now = readSaid(t, source)?.stranger;
      const heldBy = now?.deviceId;
      writeItems(t, { space, threadId, items: s.items, stamp: s.stamp, heldBy, clock, audit });
      for (const item of s.gone) putBack(t, item, source, { audit, clock, by: 'reader' });
      writeSaid(t, source, s.blocks);
      this.#reworded(t, source);
      noteTakes(t, { source, threadId, items: s.items, clock });
      if (now?.isOut === true) throwAway(t, [now.deviceId], { audit, clock });
      else tellReplaced(t, { source, threadId, items: asTold(t, s.items) });
      if (s.isOpen) t.forgetBody(sourceId(source));
      if (!isLong) this.#write(t, s.others);
      return { runId: this.#again(t, s, at) };
    };
    let left = 0;
    const last = (t: Tx, _: unknown, w: Withdrawn | null): void => {
      if (w === null) return;
      left = w.left;
      this.#tell(t, w, { source, by, values, sealed: s.items });
      FAULT: fault('catch.before_commit');
    };
    /** The withdrawal that goes on behind this. */
    const behind: string[] = [];
    let done: { runId: string | null } | null;
    try {
      const words: Words = {
        ...{ threadId, space, source, since: s.isOpen ? since : Infinity },
        ...{ swaps: values, was: s.isOpen ? s.was : [], others: s.others.map((o) => o.source) },
        isInQuestion: stranger !== undefined,
      };
      const later = (t: Tx, held: Held): void => {
        this.#later(t, held, { words, source, by }, s);
        behind.push(held.tombstone);
        FAULT: fault('catch.before_commit');
      };
      done =
        values.length === 0
          ? store.tx((t) => first(t, false))
          : await this.#withdrawals.run(words, first, { last, later });
    } catch (e) {
      await this.#intake.late.undo(s);
      throw e;
    }
    FAULT: fault('catch.after_commit');
    if (done === null) return this.#dropped(s);
    for (const item of s.gone) await this.#h().port('vault').removed(item);
    if (done.runId !== null) this.#h().port('engine').notify(threadId);
    // The model that caught it is told how often the words were left, which is known at the end.
    if (by === 'model') for (const id of behind) left = await this.#cleaning.over(id);
    return { left };
  }
  /** The other messages and answers of the owner, as they are from here on. */
  #write(t: Tx, others: readonly Rewritten[]): void {
    for (const one of others) this.#writeOne(t, one);
  }
  /** One that the store refuses for something else in it stays as it is, and holds up none of the others. */
  #writeOld(t: Tx, one: Rewritten): void {
    try {
      t.savepoint(() => this.#writeOne(t, one));
    } catch (e) {
      if (!(e instanceof XinuError) || e.code !== 'intake_missed') throw e;
      this.#h().log.error('vault.withdrawal', e, { source: sourceId(one.source) });
    }
  }
  #writeOne(t: Tx, { source, threadId, blocks, items }: Rewritten): void {
    writeSaid(t, source, blocks);
    this.#reworded(t, source);
    noteTakes(t, { source, threadId, items, clock: this.#h().clock });
    t.forgetBody(sourceId(source));
  }
  /** The start of a message names long work. It can end within a value, of which no search finds the first half. */
  #reworded(t: Tx, source: Source): void {
    if ('messageId' in source) this.#h().optional('signals')?.reworded(t, source.messageId);
  }
  /** The audit also records ordinary words left alone. Only a removal goes to the apps and the ledger. */
  #tell(t: Tx, done: Withdrawn, s: Pick<Job, 'source' | 'by' | 'values' | 'sealed'>): void {
    const { clock } = this.#h();
    const items = [...new Set(s.values.map((x) => x.item))];
    const audit = this.#h().port('audit');
    const body = { source: sourceId(s.source), items, by: s.by, left: done.left };
    if (done.tombstone === null) return audit.append(t, { kind: 'purge', body });
    const { seqs, reworded, threads, from, tombstone } = done;
    noteSeen(
      t,
      s.sealed.filter((x) => items.includes(x.item)),
      askedSince(t, threads, from),
    );
    t.prepare(
      `INSERT INTO tombstones (id, kind, match, reason, mode, created_at)
       VALUES (?, 'vault_value', ?, ?, 'purge', ?)`,
    ).run([
      ...[tombstone, JSON.stringify({ source: sourceId(s.source), items }), REASONS[s.by], clock.now()],
    ]);
    // An app drops the whole of what `refs` names, and here a few words of it went.
    const line = this.#h().optional('ledgerPort')?.purged(t, tombstone, []) ?? { n: 0 };
    const what = { refs: [], seqs, ...(reworded.length === 0 ? {} : { reworded }) };
    t.append({ type: 'purge.applied', payload: { ...line, tombstoneId: tombstone, ...what } });
    audit.append(t, { kind: 'purge', body: { ...body, tombstoneId: tombstone } });
  }

  /**
   * The words that came back into a message are read by a run, unless that would begin what the owner ended or forgot. Of
   * words that have their name now a run hears that is at work, and one that gave up for want of them goes on.
   */
  #again(t: Tx, { source, isMore, isNamed }: Settled, at: number): string | null {
    if ((!isMore && !isNamed) || this.#h().clock.now() - at > GOES_ON_MS) return null;
    const row = t
      .prepare(
        'messageId' in source
          ? 'SELECT r.id, r.state FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.id = ?'
          : 'SELECT r.id, r.state FROM cards c JOIN runs r ON r.id = c.run_id WHERE c.id = ?',
      )
      .get([sourceId(source)]);
    const [runId, state] = [String(row?.['id']), row?.['state']];
    const isWanted = row !== undefined && isNamed && state !== 'cancelled' && gaveUp(t, runId);
    if (!('messageId' in source)) {
      // The run that waited for the answer has it already, and it has no second message to read.
      const next = isWanted ? this.#h().port('signals').goOn(t, runId) : null;
      return next !== null && 'runId' in next ? next.runId : null;
    }
    if (isMore) return t.readAgain(source.messageId, { starts: state !== 'cancelled' });
    // While it is at work, the item that it has read of is gone. One that is over goes on when nothing else was said since.
    const isAtWork = state === 'running';
    const run = isWanted ? findRun(t, runId) : null;
    const goesOn =
      run !== null && (state === 'needs_owner' || (run.state !== 'outcome_unknown' && !hasGoneOn(t, run)));
    return isAtWork || goesOn ? t.readAgain(source.messageId, { starts: true, why: 'name' }) : null;
  }

  async #dropped(s: Settled): Promise<null> {
    await this.#intake.late.undo(s);
    return null;
  }
}

const notThere = (): XinuError =>
  new XinuError(
    'not_found',
    'These words stand in no message of the owner in this conversation, word for word, or the owner has said that they are no secret.',
  );
const changed = (): XinuError =>
  new XinuError('conflict', 'The message has changed meanwhile. Look at it once more.');

/** The message of the owner in this thread that says the words. */
function ownersWith(
  r: Reader,
  threadId: string,
  messageId: string | undefined,
  quote: string,
): { messageId: string } {
  const rows = r
    .prepare(
      `SELECT id, blocks FROM messages WHERE thread_id = ?1 AND role = 'owner' AND origin = 'owner'
         AND source = 'owner' AND (?2 IS NULL OR id = ?2) ORDER BY n DESC LIMIT ?3`,
    )
    .all([threadId, messageId ?? null, MESSAGES_BACK]);
  const found = rows.find((m) =>
    textsOf(JSON.parse(String(m['blocks'])) as MessageBlock[]).some((text) => text.includes(quote)),
  );
  if (found === undefined) throw notThere();
  return { messageId: String(found['id']) };
}
