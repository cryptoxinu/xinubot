/** Scores the first 20 of the best hybrid with a small reranker: `node run-rerank.ts <folder> <rows> <model> <minilm|bge-m3>`. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bench } from './bench.ts';
import { Llama, MODELS } from './embed.ts';
import { percentile } from './metrics.ts';
import { embedText } from './store.ts';

const [dir = '', rows = '50000', name = 'granite-97m', which = 'minilm'] = process.argv.slice(2);
const m = MODELS.find((x) => x.name === name);
const b = new Bench(dir, Number(rows));
const v = m === undefined ? undefined : b.vector(name, 'header', m.dim, true);
if (v === undefined) throw new Error('no vectors');
const best = b.best(v);
const l = new Llama(18470);
const out: Record<string, [number, number][]> = {};
const ms: number[] = [];
try {
  await l.start(join(dir, 'dl', which === 'minilm' ? 'rr-minilm.gguf' : 'rr-bge.gguf'), [
    '--rerank',
    '-ngl',
    '99',
    '-c',
    '8192',
    '-np',
    '20',
    '-b',
    '4096',
    '-ub',
    '4096',
  ]);
  for (const q of b.w.questions) {
    const hits = best(q).slice(0, 20);
    if (hits.length === 0) continue;
    const t = performance.now();
    const s = await l.rerank(
      q.text,
      hits.map((h) => embedText(b.item(h.n), 'header')),
    );
    ms.push(performance.now() - t);
    out[q.id] = hits.map((h, i) => [h.n, s[i] ?? 0]);
  }
} finally {
  await l.stop();
  b.close();
}
writeFileSync(join(dir, 'run', `rerank-${which}-${name}-${rows}.json`), JSON.stringify(out));
console.log(
  which,
  'ms for 20 items p50/p95',
  percentile(ms, 0.5).toFixed(0),
  percentile(ms, 0.95).toFixed(0),
);
