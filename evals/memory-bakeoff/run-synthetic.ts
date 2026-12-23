/**
 * The main comparison: `node run-synthetic.ts <folder> <rows> <tune|held> [model,model]`. Vectors come from
 * `embed-world.ts`, reranker scores from `run-rerank.ts`. One line for each option, and `<folder>/run/synthetic-*.json`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bench, LEAN, memo, type Search } from './bench.ts';
import { APPLE, MODELS } from './embed.ts';
import { hitAt, interval, mean, reciprocal, score, type Score } from './metrics.ts';
import { centre, fuse, rescore, scanBits, scanBytes, toBits, toBytes } from './vectors.ts';

/** Rows that the sign bits hand on to the exact comparison; chosen on the tuning part. */
const KEEP = 500;
const [dir = '', rows = '50000', split = 'tune', only = ''] = process.argv.slice(2);
const b = new Bench(dir, Number(rows));
const tuning = split === 'tune';
const options: Record<string, Search> = {
  '1 L12 as written': b.l12,
  '2a bm25 alone': b.bm25,
  '2b better query': b.focused,
  '6a L12, ledger first': b.withLedger(b.l12),
  '6b better query, leaned, ledger first': b.withLedger(
    b.leaned((q) => fuse([{ hits: b.focused(q), weight: 1 }]), LEAN.recency, LEAN.origin),
  ),
};
for (const m of [...MODELS, ...APPLE]) {
  if (only !== '' && !only.split(',').includes(m.name)) continue;
  const plain = b.vector(m.name, 'plain', m.dim, false);
  if (plain !== undefined) options[`3 ${m.name} ${m.dim} no header`] = plain;
  for (const dim of m.name === 'qwen3-0.6b' ? [1024, 256] : m.name === 'bekko-a25m' ? [384, 128] : [m.dim]) {
    const raw = b.vector(m.name, 'header', dim, false);
    const v = b.vector(m.name, 'header', dim, true);
    const parts = b.vectors(m.name, 'header', dim, true);
    if (raw === undefined || v === undefined || parts === undefined) continue;
    const id = `${m.name} ${dim}`;
    options[`3 ${id}`] = raw;
    options[`4a ${id} + L12`] = (q) =>
      fuse([
        { hits: b.l12(q), weight: 1 },
        { hits: v(q), weight: 1 },
      ]);
    for (const x of tuning ? [0.5, 1, 1.5, 2] : [1])
      options[`4b ${id} + better query, x${x}`] = b.hybrid(v, x);
    for (const [r, o] of tuning
      ? [
          [0.1, 0.1],
          [0.1, 0.3],
          [0.3, 0.1],
          [0.3, 0.3],
        ]
      : [[LEAN.recency, LEAN.origin]])
      options[`4c ${id} hybrid, leaned ${r}/${o}`] = b.leaned(b.hybrid(v), r as number, o as number);
    options[`6c ${id} hybrid, leaned, ledger first`] = b.best(v);
    const mid = centre(parts.data, dim);
    const bits = toBits(parts.data, dim, mid);
    const bytes = toBytes(parts.data);
    for (const keep of tuning ? [200, 500] : [KEEP]) {
      const quick: Search = memo((q) => {
        const x = parts.query(q);
        const first = scanBits(bits, dim / 32, toBits(x, dim, mid), b.allowed[q.space] as Uint32Array, keep);
        return rescore(first, x, (n) => bytes.subarray(n * dim, (n + 1) * dim), 100);
      });
      options[`7 ${id} as 6c, by sign bits, ${keep}`] = b.best(quick);
    }
    for (const [first, keep] of [
      [128, 200],
      [dim, 100],
    ] as const) {
      if (dim !== 384) continue;
      const quick: Search = memo((q) => {
        const x = parts.query(q);
        const near = scanBytes(bytes, dim, first, toBytes(x), b.allowed[q.space] as Uint32Array, keep);
        return first === dim ? near : rescore(near, x, (n) => bytes.subarray(n * dim, (n + 1) * dim), 100);
      });
      options[`8 ${id} as 6c, by ${first} whole numbers`] = b.best(quick);
    }
    for (const r of ['minilm', 'bge-m3']) {
      const f = join(dir, 'run', `rerank-${r}-${m.name}-${rows}.json`);
      if (!existsSync(f) || dim !== m.dim) continue;
      const scores = JSON.parse(readFileSync(f, 'utf8')) as Record<string, [number, number][]>;
      const by: Search = (q) =>
        (scores[q.id] ?? []).map(([n, s]) => ({ n, score: s })).sort((x, y) => y.score - x.score);
      const all = b.best(v);
      const rest = (q: Parameters<Search>[0], first: ReturnType<Search>) => [
        ...first,
        ...all(q).filter((h) => !first.some((x) => x.n === h.n)),
      ];
      options[`5a ${id} best, reranked by ${r}`] = (q) => rest(q, by(q));
      options[`5b ${id} best, fused with ${r}`] = (q) =>
        rest(
          q,
          fuse([
            { hits: all(q).slice(0, 20), weight: 1 },
            { hits: by(q), weight: 1 },
          ]),
        );
    }
  }
}
const results: Record<string, Score[]> = {};
const questions = b.w.questions.filter((q) => q.split === split && q.category !== 'no_answer');
for (const [name, f] of Object.entries(options)) {
  const list = questions.map((q) =>
    score(
      q.category,
      f(q)
        .slice(0, 10)
        .map((h) => b.item(h.n).id),
      q.evidence,
      q.stale,
      q.foreign,
    ),
  );
  results[name] = list;
  const base = results['1 L12 as written'] as Score[];
  const at6 = list.map(hitAt(6));
  const [lo, hi] = interval(at6);
  const [dl, dh] = interval(at6, base.map(hitAt(6)));
  const old = list.filter((x) => ['changed', 'contradiction'].includes(x.category));
  console.log(
    name.padEnd(52),
    ...[1, 3, 6, 10].map((k) => mean(list.map(hitAt(k))).toFixed(3)),
    'mrr',
    mean(list.map(reciprocal)).toFixed(3),
    `6:[${lo.toFixed(2)},${hi.toFixed(2)}]`,
    `vs1:[${dl.toFixed(2)},${dh.toFixed(2)}]`,
    'old first',
    mean(old.map((x) => +x.stale)).toFixed(2),
    'old only',
    mean(old.map((x) => +x.staleOnly)).toFixed(2),
    'leak',
    list.filter((x) => x.leak).length,
  );
  if (process.env['CATS'] !== undefined)
    console.log(
      '     ',
      [...new Set(list.map((x) => x.category))]
        .map((c) => `${c} ${mean(list.filter((x) => x.category === c).map(hitAt(6))).toFixed(2)}`)
        .join(' '),
    );
}
writeFileSync(join(dir, 'run', `synthetic-${rows}-${split}-${only}.json`), JSON.stringify(results));
b.close();
