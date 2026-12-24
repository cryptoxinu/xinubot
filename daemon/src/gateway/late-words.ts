import { randomUUID } from 'node:crypto';
import type { MessageBlock } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { EventRow, SqlDriver, Tx } from '../store/index.ts';
import type { Intake, Taken } from '../vault/intake.ts';
import {
  type Source,
  allHeld,
  askedSince,
  isMoved,
  moved,
  noteSeen,
  noteTakes,
  putBack,
  sourceId,
  writeItems,
} from '../vault/items.ts';
import type { Pending, Settled } from '../vault/late.ts';
import { readSaid, textsOf, writeSaid } from '../vault/source.ts';
import { Withdrawals } from '../vault/withdraw.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

export interface Caught {
  /** The names that stand in the message now. */
  standIns: string[];
}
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
  readonly #count: CatchCounts = { caught: 0, refused: 0 };

  constructor(o: { host: () => Host; intake: Intake }) {
    this.#h = o.host;
    this.#intake = o.intake;
    this.#withdrawals = new Withdrawals({
      store: () => o.host().store,
      blobs: () => o.host().port('blobs'),
      actions: () => o.host().port('actionPurge'),
      redactor: () => o.host().port('redactor'),
      clock: () => o.host().clock,
    });
  }

  get counts(): Readonly<CatchCounts> {
    return this.#count;
  }
  saw(events: readonly EventRow[]): void {
    this.#withdrawals.saw(events);
  }

  /** In the transaction that stores what was taken: waits for the reader and puts right what it says. */
  follow(source: Source, { late }: Taken): void {
    if (late === undefined) return;
    this.#settle(source, late).catch((e: unknown) => {
      // What is held back stays in the vault, and the owner can put it back at any time.
      this.#h().log.error('vault.late', e, { source: sourceId(source) });
    });
  }
  /** What the last daemon left held back, as it ended before the reader had answered, or as nobody could read. */
  async resume(): Promise<void> {
    for (const source of this.#h().store.readTx(allHeld)) {
      try {
        await this.#settle(source);
      } catch (e) {
        this.#h().log.error('vault.late', e, { source: sourceId(source) });
      }
    }
  }

  async #settle(source: Source, late?: Pending): Promise<void> {
    const op = randomUUID();
    for (let n = 1; ; n++) {
      const done = await this.#intake.late.settled(op, source, late);
      if (done === null) return;
      try {
        // The owner has put something back meanwhile, or a purge was here: then it is worked out again on what stands there.
        if (await this.#put(done, 'reader')) return;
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
        if (!(await this.#put(done, 'model'))) throw changed();
        return { standIns: [...new Set(done.open.map((o) => o.standIn))] };
      } catch (e) {
        if (!isMoved(e) || n === TRIES) throw e;
      }
    }
  }

  /** False: what was said is another text by now, and nothing was done. */
  async #put(s: Settled, by: 'reader' | 'model'): Promise<boolean> {
    const { store, clock } = this.#h();
    const audit = this.#h().port('audit');
    const { source } = s;
    const said = store.readTx((r) => readSaid(r, source));
    if (said === null) return this.#dropped(s);
    const { threadId, space, at } = said;
    const first = (t: Tx): { runId: string | null } | null => {
      if (JSON.stringify(readSaid(t, source)?.blocks) !== s.stored) return null;
      if (!s.isStill(t)) moved();
      writeItems(t, { space, items: s.items, stamp: s.stamp, clock, audit });
      for (const item of s.gone) putBack(t, item, source, { audit, clock, by: 'reader' });
      for (const { source, blocks, items } of [s, ...s.others]) {
        writeSaid(t, source, blocks);
        noteTakes(t, { source, threadId, items, clock });
        if (s.open.length > 0) t.forgetBody(sourceId(source));
      }
      return { runId: s.isMore && 'messageId' in source ? this.#again(t, source.messageId, at) : null };
    };
    const last: Parameters<Withdrawals['run']>[2] = (t, _, { seqs, threads, from, tombstone }): void => {
      const items = [...new Set(s.open.map((x) => x.item))];
      noteSeen(
        t,
        s.items.filter((x) => items.includes(x.item)),
        askedSince(t, threads, from),
      );
      t.prepare(
        `INSERT INTO tombstones (id, kind, match, reason, mode, created_at)
         VALUES (?, 'vault_value', ?, ?, 'purge', ?)`,
      ).run([
        ...[tombstone, JSON.stringify({ source: sourceId(source), items })],
        ...[by === 'model' ? 'caught' : 'reader', clock.now()],
      ]);
      // It names no id: an app drops the whole of what a purge names, and here a few words of it went.
      const line = this.#h().optional('ledgerPort')?.purged(t, tombstone, []) ?? { n: 0 };
      t.append({ type: 'purge.applied', payload: { ...line, tombstoneId: tombstone, refs: [], seqs } });
      audit.append(t, {
        kind: 'purge',
        body: { source: sourceId(source), items, tombstoneId: tombstone, by },
      });
      FAULT: fault('catch.before_commit');
    };
    let done: { runId: string | null } | null;
    try {
      const words = { threadId, source, since: at, swaps: s.open, was: s.was };
      done =
        s.open.length === 0
          ? store.tx(first)
          : await this.#withdrawals.run({ ...words, others: s.others.map((o) => o.source) }, first, last);
    } catch (e) {
      await this.#intake.late.undo(s);
      throw e;
    }
    FAULT: fault('catch.after_commit');
    if (done === null) return this.#dropped(s);
    await this.#intake.late.forget(s.gone);
    if (done.runId !== null) this.#h().port('engine').notify(threadId);
    return true;
  }

  /** The words that came back into a message are read by a run, unless that would begin what the owner ended or forgot. */
  #again(t: Tx, messageId: string, at: number): string | null {
    const run = t
      .prepare('SELECT r.state FROM messages m JOIN runs r ON r.id = m.run_id WHERE m.id = ?')
      .get([messageId]);
    if (this.#h().clock.now() - at > GOES_ON_MS) return null;
    return t.readAgain(messageId, { starts: run?.['state'] !== 'cancelled' });
  }

  async #dropped(s: Settled): Promise<false> {
    await this.#intake.late.undo(s);
    return false;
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
         AND source = 'owner' AND (?2 IS NULL OR id = ?2) ORDER BY id DESC LIMIT ?3`,
    )
    .all([threadId, messageId ?? null, MESSAGES_BACK]);
  const found = rows.find((m) =>
    textsOf(JSON.parse(String(m['blocks'])) as MessageBlock[]).some((text) => text.includes(quote)),
  );
  if (found === undefined) throw notThere();
  return { messageId: String(found['id']) };
}
