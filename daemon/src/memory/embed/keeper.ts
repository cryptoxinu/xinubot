import type { MessageBlock } from '@xinu/proto';
import type { HostProbe } from '../../engine/types.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { Row } from '../../store/driver.ts';
import { ownWords, sentencesOf } from '../pass/own-words.ts';
import { spoken } from '../predicates.ts';
import { isStop, wordsOf } from '../retrieve/stems.ts';
import type { ShortVectors } from '../retrieve/vectors.ts';
import type { Embedder } from '../types.ts';

const BATCH = 64;
/** After a sign that a question may come, the rows without a vector wait this long. */
const GIVE_WAY_MS = 2_000;
const BUSY_MS = 30_000;
/** So long it waits for a quiet processor. After that it goes on, or a Mac that others use would never be done (R-168). */
const PATIENCE_MS = 10 * 60_000;
/** Of the host, for each core: over it nothing of this kind starts. */
export const LOAD_MARK = 0.8;

export interface KeeperParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  embedder: () => Embedder;
  vectors: ShortVectors;
  host: () => HostProbe | null;
}
interface Item {
  id: string;
  code: number;
  text: string;
}

/**
 * Makes the vectors of rows, and only while the embedder is awake for a question anyway: those of new rows at once, those
 * that are missing behind them, the newest first. A question goes before all of it (rules 41 and 42).
 */
export class VectorKeeper {
  readonly #p: KeeperParts;
  #fresh: string[] = [];
  #awake = 0;
  #from = 0;
  /** When rows without a vector were first found. The embedder sleeps sooner than its patience ends, so this outlasts a sleep. */
  #since: number | null = null;
  #current: AbortController | null = null;
  #line: Promise<unknown> = Promise.resolve();

  constructor(p: KeeperParts) {
    this.#p = p;
  }

  /** A new row, told inside its transaction. While the embedder sleeps nothing happens; its next start finds the row. */
  arrived(id: string): void {
    if (!this.#p.vectors.ready) return;
    this.#later([id], 0);
  }
  /** How long nothing is made yet, as a question may come. */
  #quietIn(): number {
    return Math.max(0, this.#from - this.#p.clock.elapsed());
  }
  #later(ids: readonly string[], ms: number): void {
    const waits = this.#fresh.length > 0;
    this.#fresh.push(...ids);
    if (!waits && ids.length > 0) this.#p.clock.setTimer(ms, () => void this.#next(() => this.#news()));
  }

  /** A question may come soon: whatever is being made stops for it. */
  asked(): void {
    this.#from = this.#p.clock.elapsed() + GIVE_WAY_MS;
    this.#current?.abort();
  }

  async woken(): Promise<void> {
    const { vectors, embedder } = this.#p;
    const mine = ++this.#awake;
    await vectors.load(embedder().model);
    if (mine !== this.#awake) return;
    void this.#next(() => this.#missing(mine));
  }
  slept(): void {
    this.#awake++;
    this.#fresh = [];
    this.#current?.abort();
    this.#p.vectors.drop();
  }
  /** Resolves when all that was begun is done. */
  idle(): Promise<unknown> {
    return this.#line;
  }

  #next(work: () => Promise<void>): Promise<void> {
    const done = this.#line.then(work).catch((e: unknown) => this.#p.log().error('memory.vectors', e));
    this.#line = done;
    return done;
  }

  async #news(): Promise<void> {
    const ids = this.#fresh.splice(0);
    // The embedder does one thing after the other, so beside even one row a question would have its vector too late.
    const quiet = this.#quietIn();
    if (quiet > 0) return this.#later(ids, quiet);
    const rows = this.#p
      .store()
      .readTx((r) =>
        ids.flatMap((id) =>
          without(r, id.startsWith('fct_') ? FACTS : CHUNKS, 'x.id = ?', id, this.#p.embedder().model),
        ),
      );
    for (let i = 0; i < rows.length; i += BATCH)
      if (!(await this.#make(rows.slice(i, i + BATCH)))) {
        // A question came first: these go on when it has been quiet again.
        const left = rows.slice(i).map((x) => x.id);
        if (this.#p.vectors.ready) this.#later(left, Math.max(1, this.#quietIn()));
        return;
      }
  }

  async #missing(mine: number): Promise<void> {
    const { store, embedder, clock, host } = this.#p;
    const { model } = embedder();
    for (const from of ['facts', 'chunks'] as const)
      for (let before = Number.MAX_SAFE_INTEGER; mine === this.#awake;) {
        const rows = store().readTx((r) => missingFrom(r, from, before, model));
        if (rows.length === 0) break;
        this.#since ??= clock.elapsed();
        const patient = clock.elapsed() - this.#since < PATIENCE_MS;
        const busy = patient && ((await host()?.sample())?.loadPerCore ?? 0) >= LOAD_MARK;
        const rest = busy ? BUSY_MS : this.#quietIn();
        if (rest > 0) await this.#wait(rest);
        else if (await this.#make(rows)) before = rows.at(-1)?.n ?? 0;
      }
    if (mine !== this.#awake) return;
    this.#since = null;
    // Every row has one of the model in force now, so those of another are of no use to anybody.
    store().tx((t) => t.prepare('DELETE FROM vectors WHERE model <> ?').run([model]));
  }
  #wait(ms: number): Promise<void> {
    return new Promise((go) => this.#p.clock.setTimer(ms, go));
  }

  /**
   * False when a question came first. A text that the embedder refuses is marked and passed over; when it refuses any
   * text, it is the embedder that fails, and nothing is marked.
   */
  async #make(rows: readonly Item[]): Promise<boolean> {
    if (rows.length === 0) return true;
    try {
      return await this.#embedded(rows);
    } catch {
      if (!(await this.#embedded([]))) return false;
      if (rows.length === 1)
        try {
          return await this.#embedded(rows);
        } catch (e) {
          this.#p.log().error('memory.refused_text', e, { item: rows[0]?.id });
          this.#put(rows, [NO_VECTOR]);
          return true;
        }
      for (const row of rows) if (!(await this.#make([row]))) return false;
      return true;
    }
  }
  /** Without rows it only tries whether the embedder takes a text at all. */
  async #embedded(rows: readonly Item[]): Promise<boolean> {
    const { embedder } = this.#p;
    const stop = new AbortController();
    this.#current = stop;
    try {
      const made = await embedder().embed(rows.length === 0 ? [TRIAL] : rows.map((x) => x.text), stop.signal);
      this.#put(rows, made);
      return true;
    } catch (e) {
      if (stop.signal.aborted) return false;
      throw e;
    } finally {
      if (this.#current === stop) this.#current = null;
    }
  }
  #put(rows: readonly Item[], made: readonly Int8Array[]): void {
    const { embedder, store, vectors, clock } = this.#p;
    const { model } = embedder();
    store().tx((t) => {
      // A row that was purged meanwhile gets none.
      const there = t.prepare(
        'SELECT 1 AS n FROM (SELECT id FROM facts UNION ALL SELECT id FROM chunks) WHERE id = ?',
      );
      const put = t.prepare(
        'INSERT OR REPLACE INTO vectors (item, model, v, created_at) VALUES (?, ?, ?, ?)',
      );
      for (const [i, x] of rows.entries()) {
        const v = made[i];
        if (v === undefined || there.get([x.id]) === undefined) continue;
        put.run([x.id, model, new Uint8Array(v.buffer, v.byteOffset, v.byteLength), clock.now()]);
        if (v.length > 0) vectors.set(x.code, v);
      }
    });
  }
}
const NO_VECTOR = new Int8Array(0);
const TRIAL = 'a word';

const FACTS = `SELECT x.id, x.n * 2 AS code, x.n, x.subject, x.predicate, x.value,
  x.value || coalesce(' because ' || x.reason, '') AS text,
  (SELECT m.blocks FROM messages m WHERE m.id = x.source_msg AND m.role = 'owner') AS blocks FROM facts x WHERE`;
const CHUNKS = `SELECT x.id, x.n * 2 + 1 AS code, x.n, x.heading AS subject, NULL AS predicate, x.text FROM chunks x
  WHERE x.kind NOT IN ('document', 'pending') AND`;

/** Rows without a vector of this model, each with the text that stands for it, the newest first. */
function without(
  r: Pick<Tx, 'prepare'>,
  from: string,
  where: string,
  arg: string | number,
  model: number,
): (Item & { n: number })[] {
  return r
    .prepare(
      `${from} ${where} AND NOT EXISTS (SELECT 1 FROM vectors v WHERE v.item = x.id AND v.model = ?)
       ORDER BY x.n DESC LIMIT ${BATCH}`,
    )
    .all([arg, model])
    .map((x) => ({
      ...{ id: String(x['id']), code: Number(x['code']), n: Number(x['n']) },
      text: x['predicate'] === null ? chunkText(x) : factText(x),
    }));
}
/** A batch of facts or chunks from before that row. */
export const missingFrom = (
  r: Pick<Tx, 'prepare'>,
  what: 'facts' | 'chunks',
  before: number,
  model: number,
): (Item & { n: number })[] => without(r, what === 'facts' ? FACTS : CHUNKS, 'x.n < ?', before, model);

const chunkText = (x: Row): string =>
  [String(x['subject']), String(x['text'])].filter((s) => s !== '').join('\n');
/** The row, and the sentence of the owner that it comes from: it says more than the few words that were kept. */
function factText(x: Row): string {
  const row = `${String(x['subject'])} ${spoken(String(x['predicate']))}: ${String(x['text'])}`;
  if (typeof x['blocks'] !== 'string') return row;
  const words = wordsOf(`${String(x['subject'])} ${String(x['value'])}`).filter((w) => !isStop(w));
  const [best] = sentencesOf(ownWords(JSON.parse(x['blocks']) as MessageBlock[]))
    .map(({ text }) => {
      const there = new Set(wordsOf(text));
      return { text, n: words.filter((w) => there.has(w)).length };
    })
    .sort((a, b) => b.n - a.n);
  return best === undefined || best.n === 0 ? row : `${row}\n${best.text.slice(0, MOST_SENTENCE)}`;
}
const MOST_SENTENCE = 300;
