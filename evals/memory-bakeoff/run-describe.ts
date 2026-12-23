/**
 * Descriptions written once, when an item arrives, and searched next to its text. `node run-describe.ts <folder> write`
 * lets the on-device model of macOS write them for a sample: the evidence of the hand-written questions and other items
 * of the same space, each without sight of any question. `... score <tune|held>` compares the searches on that sample.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { HAND } from './hand.ts';
import { Llama, MODELS } from './embed.ts';
import { hitAt, interval, mean, percentile, reciprocal, score } from './metrics.ts';
import { Rng } from './rng.ts';
import { Store, type Hit } from './store.ts';
import { fuse, scanFloat } from './vectors.ts';
import { buildWorld, type Item, type Question } from './world.ts';

const [dir = '', what = '', split = 'tune'] = process.argv.slice(2);
const OTHERS = 300;
const HOW = `You index short personal notes so that their owner can find them later. For the note, write one line: what it is about in general words, then five to ten other words or short phrases that somebody might use when asking for it, separated by commas. Use words that are not in the note. English only. No explanation.`;
const w = buildWorld(10_000);
const questions = w.questions.filter((q) => ['paraphrase', 'dictated', 'language'].includes(q.category));
const wanted = new Set(questions.flatMap((q) => q.evidence));
const rest = new Rng(17)
  .shuffle(
    w.items.filter(
      (i) => i.scope === 'space:personal' && i.kind !== 'fact' && i.kind !== 'row' && !wanted.has(i.id),
    ),
  )
  .slice(0, OTHERS);
const sample = [...w.items.filter((i) => wanted.has(i.id)), ...rest];
const file = join(dir, 'run', 'described.json');

if (what === 'write') {
  const child = spawn('nice', ['-n', '10', join(dir, 'run', 'write')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  child.stdin.end(sample.map((i) => `${JSON.stringify({ how: HOW, text: i.text, most: 80 })}\n`).join(''));
  const out: Record<string, { text: string; ms: number }> = {};
  let n = 0;
  for await (const line of createInterface({ input: child.stdout }))
    out[(sample[n++] as Item).id] = JSON.parse(line) as { text: string; ms: number };
  writeFileSync(file, JSON.stringify(out));
  const ms = Object.values(out).map((x) => x.ms);
  console.log(
    `${n} of ${sample.length} written, empty ${Object.values(out).filter((x) => x.text === '').length}, ms p50/p95 ${percentile(ms, 0.5)}/${percentile(ms, 0.95)}, seconds ${(ms.reduce((a, b) => a + b, 0) / 1000).toFixed(0)}`,
  );
} else {
  const model = MODELS.find((m) => m.name === 'bekko-a25m');
  if (model === undefined) throw new Error('no model');
  const own = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, { text: string }>)
    : {};
  const variants: Record<string, (i: Item) => string> = {
    'text alone': () => '',
    'on-device model': (i) => own[i.id]?.text.replace(/\s+/g, ' ') ?? '',
    'by hand (evidence of the paraphrases only)': (i) => HAND[i.text] ?? own[i.id]?.text ?? '',
  };
  const asked = questions.filter((q) => q.split === split);
  const llama = new Llama(18495);
  const base: number[][] = [];
  try {
    await llama.start(join(dir, 'dl', model.file), [
      '--embedding',
      '--pooling',
      model.pooling,
      '-ngl',
      '99',
      '-c',
      '16384',
      '-np',
      '32',
      '-b',
      '4096',
      '-ub',
      '4096',
    ]);
    const qv = await llama.embed(
      asked.map((q) => q.text),
      model.dim,
      64,
    );
    const texts = await llama.embed(
      sample.map((i) => i.text),
      model.dim,
    );
    for (const [name, describe] of Object.entries(variants)) {
      const db = join(dir, 'run', `describe-${process.pid}.db`);
      const s = new Store(
        db,
        sample.map((i) => ({ ...i, heading: `${i.heading} ${describe(i)}`.trim() })),
        w.people,
        ['plain'],
      );
      const all = Uint32Array.from(sample.keys());
      const second =
        name === 'text alone'
          ? undefined
          : await llama.embed(
              sample.map((i) => describe(i) || i.text),
              model.dim,
            );
      const k = (q: Question): number => asked.indexOf(q);
      const near = (v: Float32Array, q: Question): Hit[] =>
        scanFloat(v, model.dim, qv.subarray(k(q) * model.dim, (k(q) + 1) * model.dim), all, 60);
      // An item counts by the nearer of its two vectors.
      const vectors = (q: Question): Hit[] => {
        const best = new Map<number, number>();
        for (const h of [...near(texts, q), ...(second === undefined ? [] : near(second, q))])
          best.set(h.n, Math.max(h.score, best.get(h.n) ?? -1));
        return [...best].map(([n, score]) => ({ n, score })).sort((a, b) => b.score - a.score);
      };
      const ways: Record<string, (q: Question) => Hit[]> = {
        'full text': (q) => s.lexical(q, 'plain'),
        vectors,
        hybrid: (q) =>
          fuse([
            { hits: s.lexical(q, 'plain'), weight: 1 },
            { hits: vectors(q), weight: 1 },
          ]),
      };
      for (const [j, [way, f]] of Object.entries(ways).entries()) {
        const r = asked.map((q) =>
          score(
            q.category,
            f(q)
              .slice(0, 10)
              .map((h) => (sample[h.n] as Item).id),
            q.evidence,
            [],
            [],
          ),
        );
        const six = r.map(hitAt(6));
        base[j] ??= six;
        const [lo, hi] = interval(six, base[j]);
        const cat = (c: string): string => mean(r.filter((x) => x.category === c).map(hitAt(6))).toFixed(2);
        console.log(
          `| ${name} | ${way} | ${[1, 3, 6].map((x) => mean(r.map(hitAt(x))).toFixed(3)).join(' | ')} | ${mean(r.map(reciprocal)).toFixed(3)} | ${lo.toFixed(2)} to ${hi.toFixed(2)} | ${cat('paraphrase')} | ${cat('dictated')} | ${cat('language')} |`,
        );
      }
      s.close();
      for (const e of ['', '-wal', '-shm']) rmSync(db + e, { force: true });
    }
  } finally {
    await llama.stop();
  }
}
