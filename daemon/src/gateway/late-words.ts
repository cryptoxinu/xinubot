import type { MessageBlock, QuestionCard } from '@xinu/proto';
import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import type { EventRow, SqlDriver, Tx } from '../store/index.ts';
import type { Intake, Settled, Taken } from '../vault/intake.ts';
import {
  type Source,
  askedSince,
  isMoved,
  noteSeen,
  noteTakes,
  putBack,
  sourceId,
  writeItems,
} from '../vault/items.ts';
import { Withdrawals } from '../vault/withdraw.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** What was said, where it stands now. */
interface Said {
  threadId: string;
  space: string;
  at: number;
  blocks: MessageBlock[];
}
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

const TRIES = 3;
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
    });
  }

  get counts(): Readonly<CatchCounts> {
    return this.#count;
  }
  saw(events: readonly EventRow[]): void {
    this.#withdrawals.saw(events);
  }

  /** In the transaction that stores what was taken: waits for the reader and puts right what it says. */
  follow(t: Tx, source: Source, taken: Taken): void {
    const { late } = taken;
    if (late === undefined) return;
    const stored = JSON.stringify(read(t, source)?.blocks);
    this.#settle(source, stored, late).catch((e: unknown) => {
      // What is held back stays in the vault, and the owner can put it back.
      this.#h().log.error('vault.late', e, { source: sourceId(source) });
    });
  }

  async #settle(source: Source, stored: string, late: NonNullable<Taken['late']>): Promise<void> {
    for (let n = 1; ; n++) {
      const done = await late.settle();
      if (done === null) return;
      try {
        await this.#put(source, stored, done, { held: late.held });
        return;
      } catch (e) {
        await this.#intake.undo(done.taken);
        if (!isMoved(e) || n === TRIES) throw e;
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
      const source = store.readTx((r) => ownersWith(r, threadId, messageId, quote));
      const said = store.readTx((r) => read(r, source));
      if (said === null) throw notThere();
      const { blocks, space } = said;
      const done = await this.#intake.caught({ blocks, space, thread: threadId, op }, quote);
      if (done === null) throw notThere();
      try {
        if (!(await this.#put(source, JSON.stringify(blocks), done, { isCaught: true }))) throw changed();
        return { standIns: [...new Set(done.open.map((o) => o.standIn))] };
      } catch (e) {
        await this.#intake.undo(done.taken);
        if (!isMoved(e) || n === TRIES) throw e;
      }
    }
  }

  /** False: what was said is another text by now, and nothing was done. */
  async #put(
    source: Source,
    stored: string,
    { taken, open, isMore }: Settled,
    o: { held?: string | null; isCaught?: true },
  ): Promise<boolean> {
    const { store, clock } = this.#h();
    const audit = this.#h().port('audit');
    const held = o.held ?? null;
    const said = store.readTx((r) => read(r, source));
    if (said === null) return this.#dropped(taken);
    const { threadId, space, at } = said;
    const first = (t: Tx): { runId: string | null } | null => {
      // The owner has put something back, or a purge was here.
      if (JSON.stringify(read(t, source)?.blocks) !== stored) return null;
      writeItems(t, { space, items: taken.items, stamp: taken.stamp, clock, audit });
      if (held !== null) putBack(t, held, source, { audit, clock, by: 'reader' });
      write(t, source, taken.blocks);
      noteTakes(t, { source, threadId, items: taken.items, clock });
      if (open.length > 0 && 'messageId' in source) t.forgetBody(source.messageId);
      const goesAgain = isMore && 'messageId' in source;
      return { runId: goesAgain ? t.readAgain(source.messageId) : null };
    };
    const last = (t: Tx, _: unknown, seqs: number[], threads: readonly string[]): void => {
      const found = new Set(open.map((x) => x.item));
      const items = taken.items.filter((s) => found.has(s.item));
      noteSeen(t, items, askedSince(t, threads, at));
      const tombstoneId = idMaker(clock)('tmb');
      t.prepare(
        `INSERT INTO tombstones (id, kind, match, reason, mode, created_at)
         VALUES (?, 'vault_value', ?, ?, 'purge', ?)`,
      ).run([
        ...[tombstoneId, JSON.stringify({ source: sourceId(source), items: [...found] })],
        ...[o.isCaught === true ? 'caught' : 'reader', clock.now()],
      ]);
      // It names no id: an app drops the whole of what a purge names, and here a few words of it went.
      const line = this.#h().optional('ledgerPort')?.purged(t, tombstoneId, []) ?? { n: 0 };
      t.append({ type: 'purge.applied', payload: { ...line, tombstoneId, refs: [], seqs } });
      audit.append(t, {
        kind: 'purge',
        body: {
          ...{ source: sourceId(source), items: [...found], tombstoneId },
          by: o.isCaught === true ? 'model' : 'reader',
        },
      });
      FAULT: fault('catch.before_commit');
    };
    const done =
      open.length === 0
        ? store.tx(first)
        : await this.#withdrawals.run({ threadId, since: at, swaps: open }, first, last);
    FAULT: fault('catch.after_commit');
    if (done === null) return this.#dropped(taken);
    if (held !== null) await this.#intake.forget(held);
    if (done.runId !== null) this.#h().port('engine').notify(threadId);
    return true;
  }

  async #dropped(taken: Pick<Taken, 'items'>): Promise<false> {
    await this.#intake.undo(taken);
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
    (JSON.parse(String(m['blocks'])) as MessageBlock[]).some(
      (b) => b.type === 'text' && b.text.includes(quote),
    ),
  );
  if (found === undefined) throw notThere();
  return { messageId: String(found['id']) };
}

function read(r: Reader, source: Source): Said | null {
  const [table, column, id] =
    'messageId' in source
      ? (['messages', 'blocks', source.messageId] as const)
      : (['cards', 'body', source.cardId] as const);
  const row = r
    .prepare(
      `SELECT x.thread_id, x.${column} AS said, x.created_at, th.space FROM ${table} x
       JOIN threads th ON th.id = x.thread_id WHERE x.id = ?`,
    )
    .get([id]);
  if (row === undefined) return null;
  const said = JSON.parse(String(row['said'])) as unknown;
  return {
    ...{ threadId: String(row['thread_id']), space: String(row['space']), at: Number(row['created_at']) },
    blocks: 'messageId' in source ? (said as MessageBlock[]) : [answerOf(said as Answered)],
  };
}
type TextBlock = Extract<MessageBlock, { type: 'text' }>;
interface Answered {
  answer?: string;
  answerRanges?: NonNullable<TextBlock['ranges']>;
}
/** The answer to a question as the block that it was taken as. */
const answerOf = ({ answer = '', answerRanges }: Answered): TextBlock => ({
  ...{ type: 'text', text: answer, inputKind: 'typed' },
  ...(answerRanges === undefined ? {} : { ranges: answerRanges }),
});

function write(t: Tx, source: Source, blocks: readonly MessageBlock[]): void {
  if ('messageId' in source) return t.rewriteMessage(source.messageId, blocks);
  const row = t.prepare('SELECT body FROM cards WHERE id = ?').get([source.cardId]);
  const [said] = blocks;
  if (row === undefined || said?.type !== 'text') return;
  const body = JSON.parse(String(row['body'])) as QuestionCard;
  delete body.answerRanges;
  t.updateCard(source.cardId, {
    body: { ...body, answer: said.text, ...(said.ranges === undefined ? {} : { answerRanges: said.ranges }) },
  });
}
