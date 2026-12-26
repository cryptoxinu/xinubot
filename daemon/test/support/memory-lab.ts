import type { TestContext } from 'node:test';
import { Ledger } from '../../src/memory/ledger.ts';
import { predicateOf } from '../../src/memory/predicates.ts';
import { HybridRetriever } from '../../src/memory/retrieve/retriever.ts';
import { isStop, wordsOf } from '../../src/memory/retrieve/stems.ts';
import { ShortVectors } from '../../src/memory/retrieve/vectors.ts';
import {
  type Embedder,
  type Fact,
  DIMENSIONS,
  type NewFact,
  type RecallQuery,
  type SpaceContext,
} from '../../src/memory/types.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { StoreOptions } from '../../src/store/index.ts';
import type { FakeClock } from './fake-clock.ts';
import { NO_LABELS, type TempStore, randomFrom, tempStore } from './temp-store.ts';

export interface LedgerLab extends TempStore {
  ledger: Ledger;
  fact(f: Partial<NewFact>): NewFact;
  keep(f: Partial<NewFact>): ReturnType<Ledger['write']>;
  facts(where?: string): Fact[];
}

/** The real store with the ledger over it, and facts of an invented person. */
export function ledgerLab(t: TestContext, o: Partial<StoreOptions> = {}): LedgerLab {
  const s = tempStore(t, o);
  const redactor = new PatternRedactor();
  const ledger = new Ledger({
    ...{
      clock: s.clock,
      redactor: () => redactor,
      newId: s.newId,
      zone: () => 'UTC',
      arrived: () => undefined,
    },
  });
  const lab = s as LedgerLab;
  lab.ledger = ledger;
  lab.fact = (f) => {
    const predicate = f.predicate ?? 'role';
    return {
      ...{
        kind: 'fact',
        scope: 'space:work',
        space: 'work',
        subject: 'Ilse Brandt',
        predicate,
        value: 'partner',
      },
      ...{ validFrom: s.clock.now(), origin: 'owner', labels: NO_LABELS, knownTo: null, knownBy: 'rule' },
      ...{ sensitive: predicateOf(predicate)?.sensitive != null, unsure: false, source: 'msg_1' },
      ...f,
    };
  };
  lab.keep = (f) => s.store.tx((tx) => ledger.write(tx, lab.fact(f)));
  lab.facts = (where = '1') =>
    s.store.readTx((r) =>
      r
        .prepare(`SELECT id FROM facts WHERE ${where} ORDER BY n`)
        .all()
        .map((x) => ledger.read(r, String(x['id'])) as Fact),
    );
  return lab;
}

/** A run of a bot in a space, as L11 describes one. */
export const contextOf = (
  o: { bot?: string; space?: string; threadId?: string; askedBy?: string | null; peers?: string[] } = {},
): SpaceContext => {
  const { bot = 'one', space = 'work', threadId = 'thr_1', askedBy = null, peers = [] } = o;
  return {
    ...{ bot, space, threadId, askedBy },
    withheld: () => [],
    scopes: () => [
      ...['owner', `space:${space}`, `bot:${bot}@${space}`, `thread:${threadId}`].map((scope) => ({
        ...{ scope, reads: ['fact' as const, 'note' as const, 'journal' as const] },
      })),
      ...peers.map((p) => ({ scope: `bot:${p}@${space}`, reads: ['note' as const] })),
    ],
  };
};

/** Words that mean the same to the embedder of the tests. */
const ALIKE: readonly (readonly string[])[] = [
  ['vet', 'veterinarian', 'animal', 'dog', 'biscuit'],
  ['fee', 'cost', 'price', 'charge'],
  ['holiday', 'vacation', 'trip', 'lisbon'],
  ['boiler', 'heating', 'warm', 'plumber'],
];
/** Gives texts that share words, or words that mean the same, vectors that lie near each other. It never leaves the test. */
export class FakeEmbedder implements Embedder {
  model = 1;
  /** Texts it was asked for. */
  asked: string[] = [];
  woken = 0;
  answer: (texts: string[], signal: AbortSignal) => Promise<Int8Array[]> = (texts) =>
    Promise.resolve(texts.map((t) => this.of(t)));

  wake(): void {
    this.woken++;
  }
  embed(texts: string[], signal: AbortSignal): Promise<Int8Array[]> {
    this.asked.push(...texts);
    return this.answer(texts, signal);
  }
  of(text: string): Int8Array {
    const sum = new Float64Array(DIMENSIONS);
    for (const w of wordsOf(text).filter((x) => !isStop(x))) {
      const meaning = ALIKE.findIndex((a) => a.includes(w));
      const random = randomFrom(seedOf(`${this.model} ${meaning < 0 ? w : `#${meaning}`}`));
      for (let i = 0; i < DIMENSIONS; i++) sum[i] = (sum[i] ?? 0) + random(2001) / 1000 - 1;
    }
    const length = Math.hypot(...sum) || 1;
    return Int8Array.from(sum, (x) => Math.round((x / length) * 400));
  }
}
const seedOf = (text: string): number =>
  [...text].reduce((h, c) => (Math.imul(h, 31) + (c.codePointAt(0) ?? 0)) >>> 0, 7);

export interface RecallLab extends LedgerLab {
  embedder: FakeEmbedder;
  vectors: ShortVectors;
  retriever: HybridRetriever;
  /** Makes the vectors of all rows and holds them ready. */
  embedAll(): Promise<void>;
  chunk(c: {
    text: string;
    kind?: string;
    scope?: string;
    heading?: string;
    path?: string;
    at?: number;
    space?: string;
  }): string;
  find(text: string, q?: Partial<RecallQuery>): ReturnType<HybridRetriever['find']>;
}
export function recallLab(t: TestContext): RecallLab {
  const lab = ledgerLab(t) as RecallLab;
  const embedder = new FakeEmbedder();
  const vectors = new ShortVectors({ store: () => lab.store, clock: lab.clock });
  const retriever = new HybridRetriever({
    ...{ store: () => lab.store, clock: lab.clock, embedder: () => embedder, vectors },
    nameOf: (bot) => `Bot ${bot}`,
  });
  t.after(() => retriever.stems.close());
  let chunks = 0;
  Object.assign(lab, {
    ...{ embedder, vectors, retriever },
    async embedAll() {
      lab.store.tx((tx) => {
        const rows = tx
          .prepare(
            "SELECT id, subject || ' ' || replace(predicate, '_', ' ') || ': ' || value AS x FROM facts UNION ALL SELECT id, text FROM chunks",
          )
          .all();
        for (const r of rows)
          tx.prepare('INSERT OR REPLACE INTO vectors (item, model, v, created_at) VALUES (?, ?, ?, 1)').run([
            ...[r['id'] ?? null, embedder.model, new Uint8Array(embedder.of(String(r['x'])).buffer)],
          ]);
      });
      vectors.drop();
      await settled(lab.clock, vectors.load(embedder.model));
    },
    chunk(c: {
      text: string;
      kind?: string;
      scope?: string;
      heading?: string;
      path?: string;
      at?: number;
      space?: string;
    }) {
      const id = lab.newId('chk');
      const {
        kind = 'note',
        scope = 'space:work',
        heading = '',
        path = `notes/${++chunks}.md`,
        space = 'work',
      } = c;
      lab.store.tx((tx) =>
        tx
          .prepare(
            `INSERT INTO chunks (id, kind, scope, space, path, heading, text, origin, labels, file_sha, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'agent', ?, 'x', ?)`,
          )
          .run([
            id,
            kind,
            scope,
            space,
            path,
            heading,
            c.text,
            JSON.stringify(NO_LABELS),
            c.at ?? lab.clock.now(),
          ]),
      );
      return id;
    },
    find: (text: string, q: Partial<RecallQuery> = {}) =>
      settled(
        lab.clock,
        retriever.find({ ctx: contextOf(), text, limit: 10, maxTokens: 900, purpose: 'auto', ...q }),
      ),
  });
  return lab;
}
/** Lets the clock run until a promise has settled. */
export async function settled<T>(clock: FakeClock, work: Promise<T>): Promise<T> {
  let done = false;
  void work.finally(() => (done = true)).catch(() => undefined);
  for (let i = 0; i < 1_000 && !done; i++) await clock.advance(1);
  return work;
}
