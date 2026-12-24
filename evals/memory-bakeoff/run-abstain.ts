/**
 * When recall should give nothing: `node run-abstain.ts <folder> <rows> <tune|held> <model> [cosine] [share]`. An item is
 * given only when its vector is near enough or enough of the question's words stand in it. Without thresholds it lists
 * the pairs that lose at most a few right items on the tuning part; with them it scores one pair.
 */
import { Bench } from './bench.ts';
import { MODELS } from './embed.ts';
import { Llama } from './embed.ts';
import { join } from 'node:path';
import { mean } from './metrics.ts';
import type { Hit } from './store.ts';

/** Messages that need no memory. The first half tunes. */
const SMALL = [
  'ok thanks',
  'yes please do',
  'what is 17 percent of 240',
  'translate good evening into French',
  'make that shorter',
  'no, stop',
  'how many grams are in an ounce',
  'write a haiku about rain',
  'what does idempotent mean',
  'great, send it',
  'sort these numbers: 4, 9, 1, 7',
  'is 97 a prime number',
  'thank you, that is all',
  'fine by me',
  'what is the capital of Peru',
  'rewrite this in a friendlier tone',
  'convert 30 Celsius to Fahrenheit',
  'spell accommodate',
  'explain how a heat pump works',
  'go ahead',
  'what day follows Monday',
  'give me a synonym for quick',
  'how long should I boil an egg',
  'undo that',
];
const [dir = '', rows = '10000', split = 'tune', name = 'bekko-a25m', cosine, share] = process.argv.slice(2);
const m = MODELS.find((x) => x.name === name);
const b = new Bench(dir, Number(rows));
const v = m === undefined ? undefined : b.vector(name, 'header', m.dim, true);
const parts = m === undefined ? undefined : b.vectors(name, 'header', m.dim, true);
if (m === undefined || v === undefined || parts === undefined) throw new Error('no vectors');
const dim = m.dim;
const STOP =
  /^(a|an|and|are|at|by|did|do|does|for|from|have|how|i|in|is|it|me|much|my|of|on|or|our|the|to|was|we|what|when|where|which|who|with|you|your)$/;
const cos = (n: number, q: Float32Array): number => {
  let s = 0;
  for (let k = 0; k < dim; k++) s += (parts.data[n * dim + k] as number) * (q[k] as number);
  return s;
};
interface Seen {
  good: boolean;
  cos: number;
  share: number;
}
const look = (text: string, q: Float32Array, hits: readonly Hit[], evidence: readonly string[]): Seen[] => {
  const words =
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((x) => !STOP.test(x)) ?? [];
  const [mine = [], ...theirs] = b.s.stems([
    words.join(' '),
    ...hits.map((h) => {
      const i = b.item(h.n);
      return `${i.subject} ${i.predicate.replaceAll('_', ' ')} ${i.heading} ${i.text}`;
    }),
  ]);
  return hits.map((h, k) => ({
    good: evidence.includes(b.item(h.n).id),
    cos: cos(h.n, q),
    share: mine.filter((t) => theirs[k]?.includes(t)).length / Math.max(1, mine.length),
  }));
};
const best = b.best(v);
const ask = b.w.questions
  .filter((q) => q.split === split)
  .map((q) => ({ q, seen: look(q.text, parts.query(q), best(q).slice(0, 6), q.evidence) }));
const l = new Llama(18460);
const small: Seen[][] = [];
try {
  await l.start(join(dir, 'dl', m.file), [
    '--embedding',
    '--pooling',
    m.pooling,
    '-ngl',
    '99',
    '-c',
    '4096',
    '-np',
    '8',
  ]);
  const mine = split === 'tune' ? SMALL.slice(0, 12) : SMALL.slice(12);
  const e = await l.embed(
    mine.map((t) => m.query + t),
    dim,
  );
  const { scanFloat, fuse } = await import('./vectors.ts');
  for (const [k, t] of mine.entries()) {
    const q = e.subarray(k * dim, (k + 1) * dim);
    const hits = fuse([
      { hits: b.s.focused({ text: t, space: 'personal' }, 60, undefined, 'plain_fts'), weight: 1 },
      { hits: scanFloat(parts.data, dim, q, b.allowed['personal'] as Uint32Array, 60), weight: 1 },
    ]).slice(0, 6);
    small.push(look(t, q, hits, []));
  }
} finally {
  await l.stop();
}
const line = (c: number, s: number): { hit: number; before: number; text: string } => {
  const keep = (x: Seen): boolean => x.cos >= c || x.share >= s;
  const answered = ask.filter((x) => x.q.category !== 'no_answer');
  const none = ask.filter((x) => x.q.category === 'no_answer');
  const before = mean(answered.map((x) => +x.seen.some((y) => y.good)));
  const hit = mean(answered.map((x) => +x.seen.some((y) => y.good && keep(y))));
  const items = mean(answered.map((x) => x.seen.filter(keep).length));
  const silent = mean(none.map((x) => +!x.seen.some(keep)));
  return {
    hit,
    before,
    text: `cosine ${c.toFixed(2)} share ${s.toFixed(2)} | right item within 6: ${hit.toFixed(3)} (without ${before.toFixed(3)}) | items given ${items.toFixed(1)} | nothing given: no-answer ${silent.toFixed(2)} (${none.length}), small talk ${mean(small.map((x) => +!x.some(keep))).toFixed(2)} (${small.length})`,
  };
};
if (cosine !== undefined && share !== undefined) console.log(line(Number(cosine), Number(share)).text);
else
  for (const s of [0.3, 0.5, 0.67, 1.01])
    for (let c = 0.2; c < 0.9; c += 0.05) {
      const r = line(c, s);
      if (r.hit >= r.before - 0.05 && line(c + 0.05, s).hit < r.before - 0.05) console.log(r.text);
    }
b.close();
