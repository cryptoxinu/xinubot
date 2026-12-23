/**
 * LongMemEval. `node run-longmem.ts <folder> embed <model> <unit> <size>` writes vectors, and
 * `node run-longmem.ts <folder> score <tune|held> <size>` scores what is there. A hit is counted by session (the
 * benchmark's label) and by turn (its mark on the very message), in the asker's own history of about 250 rounds.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Llama, MODELS } from './embed.ts';
import { loadLongMem, type Ask, type Chunk, type Unit } from './longmem.ts';
import { interval, mean } from './metrics.ts';
import { Store, type Hit } from './store.ts';
import { fuse, scanFloat } from './vectors.ts';
import type { Item } from './world.ts';

const [dir = '', what = '', a = '', b = '', c = ''] = process.argv.slice(2);
const data = (size: number) => loadLongMem(join(dir, 'dl', 'lme_s.json'), size);
const base = (model: string, unit: string, size: number): string =>
  join(dir, 'run', `lme-${model}-${unit}-${size}`);

if (what === 'embed') {
  const model = MODELS.find((m) => m.name === a);
  if (model === undefined) throw new Error(`no model ${a}`);
  const { asks, chunks } = data(Number(c));
  const list = chunks(b as Unit);
  const llama = new Llama(18450 + MODELS.indexOf(model));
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
      '16',
      '-b',
      '8192',
      '-ub',
      '8192',
    ]);
    const t = performance.now();
    // Code and tables can reach one token for two characters; 900 characters stay under the 512 of the smallest model.
    const cut = (x: string): string => model.text + x.slice(0, a === 'bge-small' ? 1000 : 1400);
    writeFileSync(
      `${base(a, b, Number(c))}.f32`,
      await llama.embed(
        list.map((x) => cut(x.text)),
        model.dim,
        128,
      ),
    );
    const s = (performance.now() - t) / 1000;
    writeFileSync(
      `${base(a, b, Number(c))}.q.f32`,
      await llama.embed(
        asks.map((x) => model.query + x.text),
        model.dim,
        32,
      ),
    );
    console.log(a, b, list.length, 'chunks', s.toFixed(0), 'seconds');
  } finally {
    await llama.stop();
  }
} else {
  const { asks, chunks } = data(Number(b));
  const split = a as Ask['split'];
  const f32 = (f: string): Float32Array => new Float32Array(new Uint8Array(readFileSync(f)).buffer);
  const report: Record<string, { type: string; session: number; turn: number; all: number }[]> = {};
  for (const unit of (c === '' ? 'round' : c).split(',') as Unit[]) {
    const list = chunks(unit);
    const rows: number[][] = asks.map(() => []);
    for (const [n, x] of list.entries()) rows[x.owner]?.push(n);
    const items = list.map((x, n): Item => ({
      id: String(n),
      kind: 'message',
      scope: `space:${x.owner}`,
      subject: '',
      predicate: '',
      heading: '',
      text: x.text,
      at: x.at,
      validTo: '',
      origin: 'owner',
    }));
    const file = join(dir, 'run', `lme-${process.pid}.db`);
    const s = new Store(file, items, [], ['l12', 'plain']);
    const lexical = (q: Ask, i: number): Hit[] => s.lexical({ text: q.text, space: String(i) }, 'plain', 60);
    const options: Record<string, (q: Ask, i: number) => Hit[]> = {
      [`${unit} | L12 as written`]: (q, i) => s.l12({ text: q.text, space: String(i), today: q.date }),
      [`${unit} | bm25 alone`]: lexical,
    };
    for (const m of MODELS) {
      const f = base(m.name, unit, Number(b));
      if (!existsSync(`${f}.q.f32`)) continue;
      const v = f32(`${f}.f32`);
      const qv = f32(`${f}.q.f32`);
      const vec = (_: Ask, i: number): Hit[] =>
        scanFloat(v, m.dim, qv.subarray(i * m.dim, (i + 1) * m.dim), Uint32Array.from(rows[i] ?? []), 60);
      options[`${unit} | ${m.name}`] = vec;
      for (const w of split === 'tune' ? [0.5, 1, 1.5, 2, 3] : [1])
        options[`${unit} | ${m.name} + bm25 x${w}`] = (q, i) =>
          fuse([
            { hits: lexical(q, i), weight: 1 },
            { hits: vec(q, i), weight: w },
          ]);
    }
    for (const [name, f] of Object.entries(options)) {
      report[name] = [];
      for (const [i, q] of asks.entries()) {
        if (q.split !== split) continue;
        const hits = f(q, i)
          .slice(0, 10)
          .map((h) => list[h.n] as Chunk);
        const rank = (ok: (x: Chunk) => boolean): number => hits.findIndex(ok) + 1;
        const six = new Set(hits.slice(0, 6).map((x) => x.session));
        report[name].push({
          type: q.type,
          session: rank((x) => q.sessions.includes(x.session)),
          turn: rank((x) => x.evidence),
          all: q.sessions.every((x) => six.has(x)) ? 1 : 0,
        });
      }
      const r = report[name];
      const at = (k: number, key: 'session' | 'turn'): number[] =>
        r.map((x) => (x[key] > 0 && x[key] <= k ? 1 : 0));
      const [lo, hi] = interval(at(6, 'turn'));
      const first = report[`round | L12 as written`] ?? report[Object.keys(report)[0] as string] ?? [];
      const [dl, dh] = interval(
        at(6, 'turn'),
        first.map((x) => (x.turn > 0 && x.turn <= 6 ? 1 : 0)),
      );
      console.log(
        name.padEnd(34),
        'turn',
        ...[1, 3, 6, 10].map((k) => mean(at(k, 'turn')).toFixed(3)),
        'mrr',
        mean(r.map((x) => (x.turn > 0 ? 1 / x.turn : 0))).toFixed(3),
        `6:[${lo.toFixed(2)},${hi.toFixed(2)}] vs first:[${dl.toFixed(2)},${dh.toFixed(2)}]`,
        'session',
        ...[1, 6].map((k) => mean(at(k, 'session')).toFixed(3)),
        'all@6',
        mean(r.map((x) => x.all)).toFixed(3),
      );
    }
    s.close();
    for (const e of ['', '-wal', '-shm']) rmSync(file + e, { force: true });
  }
  writeFileSync(join(dir, 'run', `longmem-${split}-${b}.json`), JSON.stringify(report));
}
