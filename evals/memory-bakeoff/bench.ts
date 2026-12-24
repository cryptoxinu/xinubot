/** The synthetic world with its store, its vectors and the searches that the runners compare. */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { APPLE, MODELS } from './embed.ts';
import { Store, dateRange, type Hit } from './store.ts';
import { fuse, lean, scanFloat, shorten } from './vectors.ts';
import { TODAY, buildWorld, type Item, type Question, type World } from './world.ts';

export type Search = (q: Question) => Hit[];
/** Chosen on the tuning part: how far newer items and those closer to the owner are preferred. */
export const LEAN = { recency: 0.1, origin: 0.1 };
const ORIGIN = { owner: 1, imported: 0.8, agent: 0.6, untrusted: 0.2 };
export const f32 = (f: string): Float32Array => new Float32Array(new Uint8Array(readFileSync(f)).buffer);

export const memo = (f: Search): Search => {
  const m = new Map<string, Hit[]>();
  return (q) => {
    const have = m.get(q.id) ?? f(q);
    m.set(q.id, have);
    return have;
  };
};

export class Bench {
  readonly w: World;
  readonly s: Store;
  readonly allowed: Record<string, Uint32Array> = {};
  private readonly dir: string;
  private readonly file: string;
  private readonly index: Map<string, number>;

  constructor(dir: string, rows: number) {
    this.dir = dir;
    this.w = buildWorld(rows);
    this.file = join(dir, 'run', `bench-${process.pid}.db`);
    this.s = new Store(this.file, this.w.items, this.w.people, ['l12', 'plain', 'head']);
    this.index = new Map(this.w.questions.map((q, i) => [q.id, i]));
    for (const space of ['work', 'personal'])
      this.allowed[space] = Uint32Array.from(
        this.w.items.flatMap((i, n) =>
          (i.scope === 'owner' || i.scope === `space:${space}`) && i.validTo === '' ? [n] : [],
        ),
      );
  }
  item(n: number): Item {
    return this.w.items[n] as Item;
  }
  close(): void {
    this.s.close();
    for (const e of ['', '-wal', '-shm']) rmSync(this.file + e, { force: true });
  }

  readonly l12: Search = memo((q) => this.s.replaceClosed(this.s.l12(q), q.space));
  readonly bm25: Search = memo((q) => this.s.lexical(q, 'plain'));
  readonly focused: Search = memo((q) => this.s.focused(q, 60, dateRange(q.text, TODAY), 'plain_fts'));

  /** The vectors of a model, or nothing when they were not made. `known`: a nickname came with the full name. */
  vectors(
    name: string,
    how: string,
    dim: number,
    known: boolean,
  ): { data: Float32Array; query: (q: Question) => Float32Array } | undefined {
    const m = [...MODELS, ...APPLE].find((x) => x.name === name);
    const from = [String(this.w.items.length), '50000'].find((r) =>
      existsSync(join(this.dir, 'run', `${name}-${how}-${r}.k.f32`)),
    );
    if (m === undefined || from === undefined) return undefined;
    const base = join(this.dir, 'run', `${name}-${how}-${from}`);
    // A smaller world is the beginning of a larger one, so its vectors are too.
    const data = shorten(f32(`${base}.f32`).subarray(0, this.w.items.length * m.dim), m.dim, dim);
    const asked = shorten(f32(`${base}.${known ? 'k' : 'q'}.f32`), m.dim, dim);
    return {
      data,
      query: (q) =>
        asked.subarray((this.index.get(q.id) as number) * dim, ((this.index.get(q.id) as number) + 1) * dim),
    };
  }
  vector(name: string, how: string, dim: number, known: boolean): Search | undefined {
    const v = this.vectors(name, how, dim, known);
    return v === undefined
      ? undefined
      : memo((q) => scanFloat(v.data, dim, v.query(q), this.allowed[q.space] as Uint32Array, 100));
  }
  /** Items outside a date the question names are left out, unless none is inside. */
  dated(f: Search): Search {
    return (q) => {
      const r = dateRange(q.text, TODAY);
      if (r === undefined) return f(q);
      const inside = f(q).filter((h) => this.item(h.n).at >= r.from && this.item(h.n).at <= r.to);
      return inside.length > 0 ? inside : f(q);
    };
  }
  leaned(f: Search, recency: number, origin: number): Search {
    return (q) =>
      lean(
        f(q),
        (n) => ({
          ageDays: (Date.parse(TODAY) - Date.parse(this.item(n).at)) / 86_400_000,
          origin: ORIGIN[this.item(n).origin],
        }),
        recency,
        origin,
      );
  }
  /** The ledger's answer first, then the rest; a text with a closed value gives way to the fact in force. */
  withLedger(f: Search): Search {
    return (q) => {
      const l = this.s.ledger(q);
      return this.s.replaceClosed([...l, ...f(q).filter((h) => !l.some((x) => x.n === h.n))], q.space);
    };
  }
  /** Full text and vectors by rank, weight `x` on the vectors. */
  hybrid(v: Search, x = 1): Search {
    const dated = this.dated(v);
    return (q) =>
      fuse([
        { hits: this.focused(q), weight: 1 },
        { hits: dated(q), weight: x },
      ]);
  }
  best(v: Search): Search {
    return this.withLedger(this.leaned(this.hybrid(v), LEAN.recency, LEAN.origin));
  }
}
