import type { MessageBlock } from '@xinu/proto';
import { dropFromIndex, indexAgain, isIndexed } from '../bots/import/chats/index.ts';
import { put } from '../redact/edits.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import { REMOVED, type TextRange } from './chip.ts';
import { type IsKept, findersOf, openAt } from './elsewhere.ts';
import { type SealedItem, type Source, type Taking } from './items.ts';
import { type Said, readSaid } from './source.ts';
import type { StaysKind } from './withdraw-signed.ts';
import type { Changing } from './withdraw-entry.ts';
import { type Files, type Held, type WithdrawParts, firstTime, touchedBy } from './withdraw-files.ts';
import { type Job, type Waiting, take, waitingOf, wordsOfJob } from './withdraw-job.ts';
import { Rows, type Within } from './withdraw-rows.ts';
import { changeFound } from './withdraw-space.ts';
import { forgetSearches } from './withdraw.ts';

/*
 * A withdrawal in small steps, for a space in which it takes longer than anybody should wait (L80b, rule 27e). Each step
 * leaves everything right that it touches, and says nothing new when it is done once more. So it can end anywhere, and
 * after a restart all of it is looked for again. Nothing new holds the words meanwhile, as the redactor keeps them out.
 */

type Reader = Pick<SqlDriver, 'prepare'>;
export type Step = (t: Tx) => void;
/** What the owner said elsewhere, as it stands from here on. */
export interface Rewritten {
  source: Source;
  threadId: string;
  blocks: MessageBlock[];
  items: Taking[];
}
interface Ways {
  isKept: IsKept;
  /** Writes one message or answer of the owner. */
  write: (t: Tx, one: Rewritten) => void;
}

/** So many numbers of a table go into one step. */
const [MESSAGES, EVENTS] = [50, 40];

export class Slowly {
  readonly #p: WithdrawParts;
  readonly #files: Files;
  readonly #ways: Ways;

  constructor(p: WithdrawParts, files: Files, ways: Ways) {
    [this.#p, this.#files, this.#ways] = [p, files, ways];
  }

  /** The steps in their order. What `job` has to remember is written into it by the step that does it. */
  async *steps(job: Job, held: Held): AsyncGenerator<Iterable<Step>> {
    const { reach, stands } = held;
    const words = wordsOfJob(job);
    const read = <T>(fn: (r: Reader) => T): T => this.#p.store().readTx(fn);
    const threads = [...new Set([...job.threads, ...read((r) => touchedBy(r, words, held))])];
    const from = Math.min(job.from ?? Infinity, firstTime(words, held));
    [job.threads, job.from] = [threads, from === Infinity ? null : from];

    yield read((r) => waitingOf(r, job)).map((key) => (t: Tx) => this.#owners(t, job, key));

    const waits = { actions: new Set<string>() };
    for (const thread of threads) {
      const w = await this.#files.prepare(words, held, [thread]);
      if (w === null) continue;
      for (const id of w.waits.actions) waits.actions.add(id);
      yield [
        ...w.blobs.map((b) => (t: Tx): void => {
          // A step that is another one by now was written without the words.
          if (this.#files.isThere(t, b)) this.#files.put(t, b);
        }),
        ...w.actions.map((a) => (t: Tx): void => {
          if (!job.actions.some((x) => x.id === a.id)) job.actions.push(a);
          this.#files.blank(t, a.id, held);
        }),
      ];
    }

    const change = (t: Tx, of: readonly string[], what: (rows: Rows) => void): void => {
      const w = { threads: of, actions: job.actions, waits };
      const rows = new Rows(t, w, { said: job.said, since: words.since, blobs: this.#p.blobs() }, reach);
      what(rows);
      job.reworded = [...new Set([...job.reworded, ...rows.reworded])];
    };
    const each = (table: string, size: number, what: (rows: Rows, within: Within) => void): Step[] =>
      read((r) => slicesOf(r, table, size)).map(
        (within) => (t: Tx) => change(t, threads, (rows) => what(rows, within)),
      );
    yield each('messages', MESSAGES, (rows, within) => {
      job.said.push(...rows.attached(within).map((messageId) => ({ messageId })));
      rows.messages(within);
    });
    yield each('cards', MESSAGES, (rows, within) => rows.cards(within));
    yield each('events', EVENTS, (rows, within) => {
      job.seqs = [...new Set([...job.seqs, ...rows.events(within)])];
    });
    yield threads.map((id) => (t: Tx) => change(t, [id], (rows) => rows.others()));
    yield [(t) => change(t, threads, (rows) => rows.files())];

    const left = await this.#files.leftOver(words, held);
    yield left.map((sha256) => (t: Tx) => this.#files.dropLeft(t, [sha256], from));
    yield [(t) => forgetSearches(t, stands.searches)];
    yield stands.rows.map((row) => (t: Tx) => {
      const [stays, chats]: [StaysKind[], Set<string>] = [[], new Set()];
      changeFound({ ...this.partsOf(t, job), stays, least: reach.least(null), chats }, row, reach);
      job.stays.push(...stays);
      // Until it is in the index again, its words are found by reading it.
      for (const chat of chats) {
        if (isIndexed(t, chat) && !job.chats.includes(chat)) job.chats.push(chat);
        dropFromIndex(t, [chat]);
      }
    });
    const indexer = this.#p.indexer();
    if (indexer !== null)
      yield job.chats.map((chat) => (t: Tx): void => {
        indexAgain(t, indexer, chat);
        job.chats = job.chats.filter((x) => x !== chat);
      });
  }
  partsOf(t: Tx, job: Job): Omit<Changing, 'stays' | 'least' | 'chats'> {
    const { space, threadId, tombstone, threads } = job;
    return {
      ...{ t, blobs: this.#p.blobs(), clock: this.#p.clock(), indexer: this.#p.indexer() },
      ...{ space, threadId, tombstone, threads, seqs: job.seqs, reworded: job.reworded },
    };
  }

  /** One message or answer of the owner that was still to be written. */
  #owners(t: Tx, job: Job, key: string): void {
    const waiting = take(t, key);
    const said = waiting === null ? null : readSaid(t, waiting.source);
    if (waiting === null || said === null) return;
    const { here, there } = findersOf(job.values);
    const places = openAt(said, said.threadId === job.threadId ? here : there, this.#ways.isKept);
    if (places.length === 0) return;
    this.#ways.write(t, {
      source: said.source,
      threadId: said.threadId,
      ...withStandIns(said, places, job, waiting),
    });
  }
}

/** The numbers of a table in slices. What comes later has none of the words. */
function slicesOf(r: Reader, table: string, size: number): Within[] {
  const row = r.prepare(`SELECT min(rowid) AS first, max(rowid) AS last FROM ${table}`).get();
  if (typeof row?.['first'] !== 'number') return [];
  const [first, last] = [row['first'], Number(row['last'])];
  return Array.from({ length: Math.ceil((last - first + 1) / size) }, (_, i): Within => {
    const from = first + i * size;
    return [from, Math.min(last, from + size - 1)];
  });
}

/** The words of the owner with a stand-in at each of these places. */
function withStandIns(
  said: Said,
  places: ReturnType<typeof openAt>,
  { values }: Job,
  { items }: Waiting,
): Pick<Rewritten, 'blocks' | 'items'> {
  const standIns = new Map(
    values.flatMap((v): [string, string][] => (v.isForgotten === true ? [] : [[v.item, v.standIn]])),
  );
  const at = new Map<string, SealedItem['at']>();
  const blocks = said.blocks.map((b, blockIndex): MessageBlock => {
    const its = places.filter((p) => p.block === blockIndex).sort((x, y) => x.start - y.start);
    if (b.type !== 'text' || its.length === 0) return b;
    const puts = its.map((p) => ({ ...p, text: standIns.get(p.item) ?? REMOVED }));
    const done = put(b.text, puts, b.ranges ?? []);
    const own = done.places.map((p, i): TextRange => {
      const { item = '' } = its[i] ?? {};
      return { ...p, kind: 'vault', ...(standIns.has(item) ? { item } : {}) };
    });
    for (const range of own)
      if (range.item !== undefined && !at.has(range.item)) at.set(range.item, { blockIndex, range });
    return { ...b, text: done.text, ranges: [...done.ranges, ...own].sort((x, y) => x.start - y.start) };
  });
  return {
    blocks,
    items: items.flatMap(({ n, ...s }): Taking[] => {
      const first = at.get(s.item);
      // Only what was sealed of these very places can come back into them.
      const isSame = n === places.filter((p) => p.item === s.item).length;
      return first === undefined || !isSame ? [] : [{ ...s, how: 'same', at: first }];
    }),
  };
}
