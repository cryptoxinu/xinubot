import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { DIMENSIONS } from '../types.ts';

/** The numbers of a vector that are held in memory and compared first; the model puts what matters most in front. */
const SHORT = 128;
const PAGE = 2_000;
const COMPARED_IN_FULL = 200;

export interface Hit {
  code: number;
  score: number;
}

/** The best `k` of a stream of scores, the highest first. */
class Top {
  readonly #k: number;
  #kept: Hit[] = [];
  #floor = -Infinity;
  constructor(k: number) {
    this.#k = k;
  }
  add(code: number, score: number): void {
    if (score <= this.#floor) return;
    this.#kept.push({ code, score });
    if (this.#kept.length >= this.#k * 4) this.#trim();
  }
  #trim(): void {
    this.#kept.sort((a, b) => b.score - a.score || a.code - b.code);
    this.#kept.length = Math.min(this.#kept.length, this.#k);
    if (this.#kept.length === this.#k) this.#floor = this.#kept.at(-1)?.score ?? -Infinity;
  }
  done(): Hit[] {
    this.#trim();
    return this.#kept;
  }
}

export function cosine(a: Int8Array, b: Int8Array): number {
  let [both, one, other] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    both += x * y;
    one += x * x;
    other += y * y;
  }
  return both / Math.sqrt(one * other || 1);
}
export const asVector = (v: unknown): Int8Array => {
  const bytes = v as Uint8Array;
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

const CODE = `CASE WHEN v.item GLOB 'fct_*' THEN (SELECT n * 2 FROM facts WHERE id = v.item)
  ELSE (SELECT n * 2 + 1 FROM chunks WHERE id = v.item) END`;

/** The front of every vector, in memory only while the embedder is awake. The whole ones stay in the database. */
export class ShortVectors {
  readonly #p: { store: () => Store; clock: Clock };
  #data = new Int8Array(0);
  /** Where the vector of a row stands, by the row's code; 0: it has none. */
  #slot = new Int32Array(0);
  #used = 0;
  #model: number | null = null;
  #loading: Promise<void> | null = null;

  constructor(p: { store: () => Store; clock: Clock }) {
    this.#p = p;
  }

  get ready(): boolean {
    return this.#model !== null && this.#loading === null;
  }
  get size(): number {
    return this.#used;
  }

  /** Reads them page by page, so that nothing waits for the whole. */
  load(model: number): Promise<void> {
    if (this.#model === model) return this.#loading ?? Promise.resolve();
    this.drop();
    this.#model = model;
    const here = this.#pages(model).finally(() => {
      if (this.#loading === here) this.#loading = null;
    });
    this.#loading = here;
    return here;
  }
  async #pages(model: number): Promise<void> {
    for (let after = 0; this.#model === model;) {
      const rows = this.#p.store().readTx((r) =>
        r
          .prepare(
            `SELECT v.rowid AS at, ${CODE} AS code, substr(v.v, 1, ${SHORT}) AS front FROM vectors v
             WHERE v.rowid > ? AND v.model = ? AND length(v.v) > 0 ORDER BY v.rowid LIMIT ${PAGE}`,
          )
          .all([after, model]),
      );
      for (const r of rows) if (r['code'] !== null) this.set(Number(r['code']), asVector(r['front']));
      if (rows.length < PAGE) return;
      after = Number(rows.at(-1)?.['at']);
      await new Promise<void>((go) => this.#p.clock.setTimer(0, go));
    }
  }
  set(code: number, v: Int8Array): void {
    if (this.#model === null) return;
    if (code >= this.#slot.length)
      this.#slot = grown(this.#slot, new Int32Array(Math.max(code + 1024, code * 2)));
    let slot = this.#slot[code] ?? 0;
    if (slot === 0) {
      slot = ++this.#used;
      this.#slot[code] = slot;
      if (slot * SHORT > this.#data.length)
        this.#data = grown(this.#data, new Int8Array(Math.max(slot + 1024, slot * 2) * SHORT));
    }
    this.#data.set(v.subarray(0, SHORT), (slot - 1) * SHORT);
  }
  /** Of a row that is gone or new: the number of a row that went may come again. */
  clear(code: number): void {
    if (code < this.#slot.length) this.#slot[code] = 0;
  }
  drop(): void {
    this.#data = new Int8Array(0);
    this.#slot = new Int32Array(0);
    this.#used = 0;
    this.#model = null;
  }

  /** Compares the question with every row in `allowed`, and no other: first the fronts, then the best in full. */
  nearest(r: Pick<Tx, 'prepare'>, question: Int8Array, allowed: Int32Array, k: number): Hit[] {
    const model = this.#model;
    if (model === null) return [];
    const [data, slots] = [this.#data, this.#slot];
    const front = question.subarray(0, SHORT);
    const top = new Top(COMPARED_IN_FULL);
    for (const code of allowed) {
      const slot = slots[code] ?? 0;
      if (slot === 0) continue;
      const at = (slot - 1) * SHORT;
      let s = 0;
      for (let i = 0; i < SHORT; i++) s += (data[at + i] as number) * (front[i] as number);
      top.add(code, s);
    }
    return this.#whole(
      r,
      question,
      top.done().map((h) => h.code),
    ).slice(0, k);
  }
  /** Of these rows, the nearest, however far away they are. */
  closest(r: Pick<Tx, 'prepare'>, question: Int8Array, codes: readonly number[], k: number): number[] {
    return this.#whole(r, question, codes)
      .slice(0, k)
      .map((h) => h.code);
  }
  /** Of these rows, the ones whose vector is known and further away than `floor`. */
  far(r: Pick<Tx, 'prepare'>, question: Int8Array, codes: readonly number[], floor: number): Set<number> {
    return new Set(this.#whole(r, question, codes).flatMap((h) => (h.score < floor ? [h.code] : [])));
  }
  #whole(r: Pick<Tx, 'prepare'>, question: Int8Array, codes: readonly number[]): Hit[] {
    return r
      .prepare(
        `SELECT j.value AS code, v.v FROM json_each($codes) j JOIN vectors v ON v.model = $model AND length(v.v) > 0 AND v.item =
           CASE j.value & 1 WHEN 0 THEN (SELECT id FROM facts WHERE n = j.value >> 1)
             ELSE (SELECT id FROM chunks WHERE n = j.value >> 1) END`,
      )
      .all({ codes: JSON.stringify(codes), model: this.#model })
      .map((v) => ({ code: Number(v['code']), score: cosine(question, asVector(v['v'])) }))
      .sort((a, b) => b.score - a.score || a.code - b.code);
  }
}

function grown<T extends Int8Array | Int32Array>(from: T, to: T): T {
  to.set(from);
  return to;
}
export const isVector = (v: Int8Array | undefined): v is Int8Array => v?.length === DIMENSIONS;
