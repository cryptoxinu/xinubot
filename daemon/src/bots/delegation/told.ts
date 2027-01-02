import type { CardRecord, Labels } from '@xinu/proto';
import { putNotice } from '../../engine/health.ts';
import { ACTIVE_STATES } from '../../engine/links.ts';
import { HEAD, type Reader, isActive, readRun, runsWhere } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { HIDDEN } from '../../memory/tombstones.ts';
import type { EventRow, Tx } from '../../store/index.ts';
import type { OwnerCancel } from './cancel.ts';
import { nameOfBot } from './links.ts';
import type { DelegationParts } from './parts.ts';
import type { Passed, Said } from './sensitive.ts';
import { tasksWhere } from './tasks.ts';

/** The code of the notice that another bot was told what may be something private, with "Undo" (R-543). */
export const TOLD_BOT = 'told_bot';
const NOTICE = `kind = 'notice' AND json_extract(body, '$.code') = '${TOLD_BOT}'`;
/** The tap takes the buttons from the card; an "OK" leaves them there. */
const TAKEN_BACK = `${NOTICE} AND json_array_length(body, '$.actions') = 0`;
const QUOTED = 200;
const quote = (text: string): string =>
  text.length > QUOTED ? `“${text.slice(0, QUOTED - 1)}…”` : `“${text}”`;

/** The owner has taken back what that bot was told from this thread, so from now on they are asked first. */
export const wasTakenBack = (r: Reader, threadId: string, bot: string): boolean =>
  r
    .prepare(
      `SELECT 1 FROM cards c JOIN runs k ON k.id = c.run_id
       WHERE c.thread_id = ? AND k.bot = ? AND c.id IN (SELECT id FROM cards WHERE ${TAKEN_BACK})`,
    )
    .get([threadId, bot]) !== undefined;

/** What such a run was told, said and heard of. What the owner has said there meanwhile stays, and so does its answer. */
const HELD = `m.role <> 'owner' AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = m.run_id AND o.link IS NULL)`;

/** What a bot hears from a chat. */
interface Hearing {
  from: Run;
  bot: string;
  space: string;
  passed: readonly Passed[];
}

/**
 * What was told and not asked about, as it may as well mean something else or the owner had allowed it: it stands in the
 * thread, and "Undo" ends the work and takes out what the other bot was told. It is all in the rows, so a crash loses nothing of it.
 */
export class Told {
  readonly #p: DelegationParts;
  readonly #cancel: OwnerCancel;
  /** Taken back, and not out yet. */
  readonly #due = new Set<string>();
  #going: Promise<void> = Promise.resolve();
  #isClosed = false;

  constructor(p: DelegationParts, cancel: OwnerCancel) {
    this.#p = p;
    this.#cancel = cancel;
  }

  /**
   * In the transaction that tells it. One notice for each run, however much it is told: with every doubt, and with what
   * goes over by an order or an earlier yes, the first time that this bot hears it from this chat.
   */
  note(
    t: Tx,
    o: Omit<Hearing, 'passed'> & {
      runId: string;
      said: Pick<Said<object>, 'doubts' | 'passed' | 'isSeen'>;
      labels: Labels;
    },
  ): void {
    const { doubts, passed, isSeen } = o.said;
    const first = this.#first(t, { ...o, passed });
    if (isSeen || (doubts.length === 0 && first.length === 0)) return;
    const name = nameOfBot(this.#p, t, o.bot);
    const said = [...new Set([...first, ...doubts])].map(quote).join(' ');
    const there = t
      .prepare(`SELECT id, body FROM cards WHERE run_id = ? AND state = 'open' AND ${NOTICE}`)
      .get([o.runId]);
    if (there !== undefined) {
      const body = JSON.parse(String(there['body'])) as Extract<CardRecord, { kind: 'notice' }>['body'];
      t.updateCard(String(there['id']), { body: { ...body, text: `${body.text}\n${said}` } });
      return;
    }
    putNotice(t, {
      ...{ code: TOLD_BOT, actions: ['undo', 'ack'], threadId: o.from.threadId, runId: o.runId },
      labels: o.labels,
      text: `Told ${name} something ${first.length === 0 ? 'that may be private' : 'private, as you have ordered or allowed'}. Undo ends that work, ${name} forgets what it was told for it, and you are asked from then on.\n${said}`,
    });
  }
  /** The sentences with a fact that was not told yet since the owner last took something back. From now on it was. */
  #first(t: Tx, { from, bot, space, passed }: Hearing): string[] {
    if (passed.length === 0) return [];
    const since = this.#p.keptBack.since(t, from.threadId, { bot, space }, 'taken');
    const last = t.prepare(
      'SELECT seq FROM told_facts WHERE thread_id = ? AND bot = ? AND space = ? AND fact_id = ?',
    );
    const put = t.prepare(
      `INSERT INTO told_facts (thread_id, bot, space, fact_id, created_at, seq) VALUES (?, ?, ?, ?, ?, ${HEAD})
       ON CONFLICT DO UPDATE SET created_at = excluded.created_at, seq = excluded.seq`,
    );
    return passed.flatMap(({ fact, said }) => {
      const key = [from.threadId, bot, space, fact];
      const before = last.get(key);
      put.run([...key, this.#p.clock.now()]);
      return before === undefined || Number(before['seq']) < since ? said : [];
    });
  }

  /** Inside the transaction of the tap: nothing of it goes on from here. */
  undo(t: Tx, card: CardRecord, by: string): void {
    if (card.kind !== 'notice' || card.runId === undefined)
      throw new XinuError('unsupported', 'there is nothing to undo');
    t.updateCard(card.id, { body: { ...card.body, actions: [] } });
    const told = readRun(t, card.runId);
    // Or the order and the yes that let it through would do so again.
    this.#p.keptBack.takenBack(t, told);
    // What it has given to others knows of it too.
    for (const run of [told, ...below(t, told)]) {
      const task = run.link === 'handoff' ? taskOf(t, run) : null;
      if (task !== null && task.state !== 'done') this.#cancel.in(t, task.id, by);
      else if (isActive(run.state)) this.#p.linked().cancelIn(t, run.id, by);
    }
    // It has committed by then, and nothing is found when it has not.
    queueMicrotask(() => {
      this.look();
    });
  }

  /** At the start and after each tap. */
  look(): void {
    if (this.#isClosed) return;
    const left = this.#p.store().readTx((r) =>
      r
        .prepare(
          `SELECT c.run_id AS id FROM cards c JOIN runs k ON k.id = c.run_id
           WHERE c.id IN (SELECT id FROM cards WHERE ${TAKEN_BACK}) AND EXISTS (
             SELECT 1 FROM messages m WHERE m.thread_id = k.thread_id AND ${HELD} AND m.id NOT IN (${HIDDEN}))`,
        )
        .all(),
    );
    for (const { id } of left) {
      this.#due.add(String(id));
      for (const run of this.#runs(String(id)))
        if (this.#p.engine().underWay(run.id)) this.#p.engine().cancel(run.id, 'undo');
    }
    this.#takeOut();
  }
  saw(events: readonly EventRow[]): void {
    if (this.#due.size > 0 && events.some((e) => e.type === 'run.state')) this.#takeOut();
  }

  #runs(id: string): Run[] {
    return this.#p.store().readTx((r) => {
      const told = readRun(r, id);
      return [told, ...below(r, told)];
    });
  }

  /**
   * Nothing is taken from under a run: neither one that still ends its step, nor one of the thread that told it, which has
   * the same words in what it works with.
   */
  #isBusy(runs: readonly Run[]): boolean {
    if (runs.some((run) => this.#p.engine().underWay(run.id))) return true;
    const threads = JSON.stringify(runs.map((run) => run.threadId));
    const active = `state IN (${ACTIVE_STATES}) AND thread_id IN (
      SELECT value FROM json_each(?1) UNION
      SELECT k.thread_id FROM runs k WHERE k.id = ?2)`;
    return this.#p.store().readTx((r) => runsWhere(r, active, [threads, runs[0]?.parentId ?? ''])).length > 0;
  }

  #takeOut(): void {
    for (const id of this.#due) {
      const runs = this.#runs(id);
      if (this.#isBusy(runs)) continue;
      this.#due.delete(id);
      this.#going = this.#going.then(async () => {
        try {
          const refs = this.#p.store().readTx((r) => runs.flatMap((run) => heldBy(r, run)));
          if (!this.#isClosed) await this.#p.purger()?.reapply({ refs });
        } catch (e) {
          // The next start does it.
          this.#p.log().error('delegation.undo', e, { run: id });
        }
      });
    }
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    await this.#going;
  }
}

const taskOf = (r: Reader, run: Run) =>
  tasksWhere(r, 'thread_id = ? AND root_run_id IS NOT NULL', [run.threadId])[0] ?? null;

/** What it has begun with others, and they in turn. The news of an end goes on where it was asked for. */
const below = (r: Reader, { id }: Pick<Run, 'id'>): Run[] =>
  runsWhere(
    r,
    `link IN ('consult', 'spawn', 'handoff') AND id IN (
       WITH RECURSIVE b (id) AS (
         SELECT id FROM runs WHERE parent_id = ? UNION SELECT k.id FROM runs k JOIN b ON k.parent_id = b.id)
       SELECT id FROM b)`,
    [id],
  );

/** With the title of its thread, which was opened for it, and its task. */
const heldBy = (r: Reader, { threadId }: Run): string[] => [
  `title:${threadId}`,
  ...r
    .prepare(
      `SELECT m.id FROM messages m WHERE m.thread_id = ?1 AND ${HELD} UNION ALL SELECT id FROM tasks WHERE thread_id = ?1`,
    )
    .all([threadId])
    .map((x) => String(x['id'])),
];
