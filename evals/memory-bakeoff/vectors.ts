import type { Hit } from './store.ts';

/** Shortens unit vectors to their first `to` numbers and makes them unit vectors again (Matryoshka models). */
export function shorten(v: Float32Array, dim: number, to: number): Float32Array {
  if (to === dim) return v;
  const n = v.length / dim;
  const out = new Float32Array(n * to);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < to; k++) s += (v[i * dim + k] as number) ** 2;
    const f = 1 / Math.sqrt(s || 1);
    for (let k = 0; k < to; k++) out[i * to + k] = (v[i * dim + k] as number) * f;
  }
  return out;
}

/** The best `k` of a scored stream, highest first. */
class Top {
  private readonly heap: Hit[] = [];
  private readonly k: number;
  floor = -Infinity;
  constructor(k: number) {
    this.k = k;
  }
  add(n: number, score: number): void {
    if (score <= this.floor) return;
    this.heap.push({ n, score });
    if (this.heap.length >= this.k * 4) this.trim();
  }
  private trim(): void {
    this.heap.sort((a, b) => b.score - a.score || a.n - b.n);
    this.heap.length = Math.min(this.heap.length, this.k);
    if (this.heap.length === this.k) this.floor = (this.heap[this.k - 1] as Hit).score;
  }
  done(): Hit[] {
    this.trim();
    return this.heap;
  }
}

/** Every vector compared. `allowed` holds the row numbers of the scopes that may be read: nothing else is touched. */
export function scanFloat(
  data: Float32Array,
  dim: number,
  query: Float32Array,
  allowed: Uint32Array,
  k: number,
): Hit[] {
  const top = new Top(k);
  for (const n of allowed) {
    const o = n * dim;
    let a = 0;
    let b = 0;
    for (let i = 0; i < dim; i += 2) {
      a += (data[o + i] as number) * (query[i] as number);
      b += (data[o + i + 1] as number) * (query[i + 1] as number);
    }
    top.add(n, a + b);
  }
  return top.done();
}

/** The mean of the vectors. Models put all texts on one side of some axes; signs tell more once that is taken off. */
export function centre(v: Float32Array, dim: number, sample = 5000): Float32Array {
  const out = new Float32Array(dim);
  const n = Math.min(sample, v.length / dim);
  for (let i = 0; i < n; i++)
    for (let k = 0; k < dim; k++) out[k] = (out[k] as number) + (v[i * dim + k] as number) / n;
  return out;
}
/** One bit for each number of a vector: above or below the centre. 48 bytes for 384 numbers. */
export function toBits(v: Float32Array, dim: number, mid: Float32Array = new Float32Array(dim)): Uint32Array {
  const words = dim / 32;
  const n = v.length / dim;
  const out = new Uint32Array(n * words);
  for (let i = 0; i < n; i++)
    for (let k = 0; k < dim; k++)
      if ((v[i * dim + k] as number) > (mid[k] as number))
        out[i * words + (k >> 5)] = ((out[i * words + (k >> 5)] as number) | (1 << (k & 31))) >>> 0;
  return out;
}
export function toBytes(v: Float32Array): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++)
    out[i] = Math.max(-127, Math.min(127, Math.round((v[i] as number) * 400)));
  return out;
}
/** The `k` rows whose signs differ least from those of the question; the score is minus the number of differences. */
export function scanBits(
  bits: Uint32Array,
  words: number,
  query: Uint32Array,
  allowed: Uint32Array,
  k: number,
): Hit[] {
  const top = new Top(k);
  for (const n of allowed) {
    const o = n * words;
    let d = 0;
    for (let i = 0; i < words; i++) {
      let x = ((bits[o + i] as number) ^ (query[i] as number)) | 0;
      x -= (x >>> 1) & 0x55555555;
      x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
      d += Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }
    top.add(n, -d);
  }
  return top.done();
}
/** Bits first, then the exact comparison of the few that are left, which `load` brings from the disk. */
export function rescore(
  first: readonly Hit[],
  query: Float32Array,
  load: (n: number) => Int8Array,
  k: number,
): Hit[] {
  return first
    .map(({ n }) => {
      const v = load(n);
      let s = 0;
      for (let i = 0; i < query.length; i++) s += (v[i] as number) * (query[i] as number);
      return { n, score: s / 400 };
    })
    .sort((a, b) => b.score - a.score || a.n - b.n)
    .slice(0, k);
}

/** Leans a fused ranking to what is newer and closer to the owner, by a small share of the score. */
export function lean(
  hits: readonly Hit[],
  of: (n: number) => { ageDays: number; origin: number },
  recency: number,
  origin: number,
): Hit[] {
  return hits
    .map((h) => {
      const i = of(h.n);
      return {
        n: h.n,
        score:
          h.score * (1 + recency * 0.5 ** (Math.max(0, i.ageDays) / 365)) * (1 - origin * (1 - i.origin)),
      };
    })
    .sort((a, b) => b.score - a.score || a.n - b.n);
}

export function fuse(lists: readonly { hits: readonly Hit[]; weight: number }[], k = 60): Hit[] {
  const m = new Map<number, number>();
  for (const { hits, weight } of lists)
    for (const [r, h] of hits.entries()) m.set(h.n, (m.get(h.n) ?? 0) + weight / (k + r + 1));
  return [...m].map(([n, score]) => ({ n, score })).sort((a, b) => b.score - a.score || a.n - b.n);
}
/** Whole numbers compared on the first `dim` of `stride` numbers of each vector; the rest of them stays on disk. */
export function scanBytes(
  data: Int8Array,
  stride: number,
  dim: number,
  query: Int8Array,
  allowed: Uint32Array,
  k: number,
): Hit[] {
  const top = new Top(k);
  for (const n of allowed) {
    const o = n * stride;
    let s = 0;
    for (let i = 0; i < dim; i++) s += (data[o + i] as number) * (query[i] as number);
    top.add(n, s);
  }
  return top.done();
}
