/** Scores the options without a model: `node run-lexical.ts <folder> <rows> <tune|held>`. */
import { rmSync } from 'node:fs';
import { hitAt, interval, mean, percentile, reciprocal, score, type Score } from './metrics.ts';
import { Store, dateRange, type Hit } from './store.ts';
import { TODAY, buildWorld, type Item } from './world.ts';
import { join } from 'node:path';

const [dir = '', rows = '50000', split = 'tune'] = process.argv.slice(2);
const w = buildWorld(Number(rows));
const file = join(dir, 'run', `lex-${process.pid}.db`);
const s = new Store(file, w.items, w.people, ['l12', 'plain', 'head', 'tri']);
const rrf = (lists: Hit[][], k = 60): Hit[] => {
  const m = new Map<number, number>();
  for (const l of lists) l.forEach((h, r) => m.set(h.n, (m.get(h.n) ?? 0) + 1 / (k + r + 1)));
  return [...m].map(([n, x]) => ({ n, score: x })).sort((a, b) => b.score - a.score);
};
const range = (q: { text: string }) => dateRange(q.text, TODAY);
type Q = (typeof w.questions)[number];
const OPTIONS: Record<string, (q: Q) => Hit[]> = {
  'l12 exact': (q) => s.replaceClosed(s.l12(q), q.space),
  'bm25 only': (q) => s.lexical(q, 'plain'),
  '+ header': (q) => s.lexical(q, 'head'),
  '+ synonyms': (q) => s.lexical(q, 'syn'),
  '+ date range': (q) => {
    const r = range(q);
    return r === undefined ? s.lexical(q, 'plain') : s.lexical(q, 'plain', 60, r);
  },
  'focused plain': (q) => s.focused(q, 60, range(q), 'plain_fts'),
  'focused head': (q) => s.focused(q, 60, range(q)),
  'focused + ledger': (q) => {
    const l = s.ledger(q);
    return s.replaceClosed(
      [...l, ...s.focused(q, 60, range(q)).filter((h) => !l.some((x) => x.n === h.n))],
      q.space,
    );
  },
  'l12 + ledger': (q) => {
    const l = s.ledger(q);
    return s.replaceClosed([...l, ...s.l12(q).filter((h) => !l.some((x) => x.n === h.n))], q.space);
  },
  'trigram only': (q) => s.trigram(q),
};
const out: Record<string, Score[]> = {};
try {
  for (const [name, f] of Object.entries(OPTIONS)) {
    const ms: number[] = [];
    out[name] = w.questions
      .filter((q) => q.split === split)
      .map((q) => {
        const t = performance.now();
        const hits = f(q);
        ms.push(performance.now() - t);
        return {
          ...score(
            q.category,
            hits.slice(0, 10).map((h) => (w.items[h.n] as Item).id),
            q.evidence,
            q.stale,
            q.foreign,
          ),
        };
      });
    const a = (out[name] ?? []).filter((x) => x.category !== 'no_answer');
    const [lo, hi] = interval(a.map(hitAt(6)));
    console.log(
      name.padEnd(14),
      ...[1, 3, 6, 10].map((k) => mean(a.map(hitAt(k))).toFixed(3)),
      'mrr',
      mean(a.map(reciprocal)).toFixed(3),
      `[${lo.toFixed(2)},${hi.toFixed(2)}]`,
      'leaks',
      a.filter((x) => x.leak).length,
      'p50/p95',
      percentile(ms, 0.5).toFixed(1),
      percentile(ms, 0.95).toFixed(1),
    );
    const cats = [...new Set(a.map((x) => x.category))];
    console.log(
      '   ',
      cats.map((c) => `${c} ${mean(a.filter((x) => x.category === c).map(hitAt(6))).toFixed(2)}`).join(' '),
      '| stale first',
      mean(a.filter((x) => ['changed', 'contradiction'].includes(x.category)).map((x) => +x.stale)).toFixed(
        2,
      ),
    );
  }
} finally {
  s.close();
  for (const e of ['', '-wal', '-shm']) rmSync(file + e, { force: true });
}
