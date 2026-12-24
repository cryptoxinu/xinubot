/**
 * An idea found after the held-out run, so it is tried on the tuning part only: the best vector hits keep places among
 * the first six, for questions that share no word with their answer. `node run-places.ts <folder> <rows>`.
 */
import { Bench, type Search } from './bench.ts';
import { hitAt, mean, score } from './metrics.ts';

const [dir = '', rows = '50000'] = process.argv.slice(2);
const b = new Bench(dir, Number(rows));
const v = b.vector('bekko-a25m', 'header', 384, true);
if (v === undefined) throw new Error('no vectors');
const best = b.best(v);
const keep =
  (n: number): Search =>
  (q) => {
    const all = best(q);
    const near = v(q).slice(0, n);
    const six = all.slice(0, 6);
    const add = near.filter((h) => !six.some((x) => x.n === h.n));
    const front = [...six.slice(0, 6 - add.length), ...add];
    return [...front, ...all.filter((h) => !front.some((x) => x.n === h.n))];
  };
const questions = b.w.questions.filter((q) => q.split === 'tune' && q.category !== 'no_answer');
for (const n of [0, 1, 2, 3]) {
  const r = questions.map((q) =>
    score(
      q.category,
      keep(n)(q)
        .slice(0, 10)
        .map((h) => b.item(h.n).id),
      q.evidence,
      q.stale,
      q.foreign,
    ),
  );
  const p = r.filter((x) => x.category === 'paraphrase');
  console.log(
    `${n} places: within 1/3/6 ${[1, 3, 6].map((k) => mean(r.map(hitAt(k))).toFixed(3)).join(' ')}, paraphrase within 6 ${mean(p.map(hitAt(6))).toFixed(2)}`,
  );
}
b.close();
