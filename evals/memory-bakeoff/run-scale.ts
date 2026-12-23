/**
 * Time, memory and disk at one size: `node run-scale.ts <folder> <rows>`. Vectors are random here, since time does not
 * depend on their values. Gives elapsed time and the processor time of this process, as the machine may be busy.
 */
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { percentile } from './metrics.ts';
import { Rng } from './rng.ts';
import { Store, dateRange, type Lexical } from './store.ts';
import { fuse, rescore, scanBits, scanFloat, toBits, toBytes } from './vectors.ts';
import { TODAY, buildWorld } from './world.ts';

const [dir = '', rows = '5000'] = process.argv.slice(2);
const DIM = 384;
const w = buildWorld(Number(rows));
const n = w.items.length;
const out: Record<string, unknown> = { rows: n };
const mb = (b: number): number => Math.round(b / 1e5) / 10;
const cpu = (): number => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
const file = join(dir, 'run', `scale-${process.pid}.db`);
const clean = (): void => {
  for (const e of ['', '-wal', '-shm']) rmSync(file + e, { force: true });
};
const time = (f: () => unknown): { ms: number; cpu: number } => {
  const t = performance.now();
  const c = cpu();
  f();
  return { ms: performance.now() - t, cpu: cpu() - c };
};
try {
  // Disk and build time of each index, one after another.
  let base = 0;
  for (const indexes of [[], ['l12'], ['plain'], ['tri']] as Lexical[][]) {
    if (indexes[0] === 'tri' && n > 60_000) continue;
    clean();
    let s: Store | undefined;
    const t = time(() => (s = new Store(file, w.items, w.people, indexes)));
    s?.db.exec('pragma wal_checkpoint(truncate)');
    const size = statSync(file).size;
    if (indexes.length === 0) base = size;
    out[`disk_mb ${indexes[0] ?? 'rows'}`] = mb(indexes.length === 0 ? size : size - base);
    out[`build_s ${indexes[0] ?? 'rows'}`] = Math.round(t.ms) / 1000;
    s?.close();
  }
  clean();
  const s = new Store(file, w.items, w.people, ['l12', 'plain']);
  // One message more, in its own transaction, as when it arrives.
  const add = s.db.prepare(`insert into plain_fts(rowid, head, text) values (?,?,?)`);
  const inserts: number[] = [];
  for (let k = 0; k < 50; k++)
    inserts.push(time(() => add.run(n + k, 'Re: something', w.items[k]?.text ?? '')).ms);
  out['index_one_ms p50'] = percentile(inserts, 0.5).toFixed(2);

  const rng = new Rng(5);
  const v = new Float32Array(n * DIM);
  for (let i = 0; i < v.length; i++) v[i] = (rng.next() - 0.5) * 0.17;
  const bits = toBits(v, DIM);
  const bytes = toBytes(v);
  s.db.exec('create table vec(n integer primary key, v blob, b blob); begin');
  const put = s.db.prepare('insert into vec values (?,?,?)');
  for (let i = 0; i < n; i++)
    put.run(i, new Uint8Array(bytes.buffer, i * DIM, DIM), new Uint8Array(bits.buffer, i * 48, 48));
  s.db.exec('commit; pragma wal_checkpoint(truncate)');
  const allowed = { work: [] as number[], personal: [] as number[] };
  for (const [i, x] of w.items.entries())
    if (x.validTo === '') allowed[x.scope === 'space:work' ? 'work' : 'personal'].push(i);
  const lists = { work: Uint32Array.from(allowed.work), personal: Uint32Array.from(allowed.personal) };
  const get = s.db.prepare('select v from vec where n=?');
  const load = (i: number): Int8Array => {
    const b = (get.get(i) as { v: Uint8Array }).v;
    return new Int8Array(b.buffer, b.byteOffset, b.byteLength);
  };
  const qs = w.questions.filter((_, i) => i % 9 === 0);
  const tests: Record<string, (q: (typeof qs)[number], x: Float32Array, xb: Uint32Array) => unknown> = {
    'L12 as written': (q) => s.replaceClosed(s.l12(q), q.space),
    'better query': (q) => s.focused(q, 60, dateRange(q.text, TODAY), 'plain_fts'),
    'float scan': (q, x) => scanFloat(v, DIM, x, lists[q.space], 100),
    'bits, then 200 exact': (q, x, xb) => rescore(scanBits(bits, 12, xb, lists[q.space], 200), x, load, 60),
    'hybrid with bits': (q, x, xb) =>
      fuse([
        { hits: s.focused(q, 60, undefined, 'plain_fts'), weight: 1 },
        { hits: rescore(scanBits(bits, 12, xb, lists[q.space], 200), x, load, 60), weight: 1 },
      ]),
  };
  for (const [name, f] of Object.entries(tests)) {
    const ms: number[] = [];
    const cp: number[] = [];
    for (const [k, q] of [...qs, ...qs].entries()) {
      const x = v.slice(k * DIM, (k + 1) * DIM);
      const xb = toBits(x, DIM);
      const t = time(() => f(q, x, xb));
      if (k >= qs.length) {
        ms.push(t.ms);
        cp.push(t.cpu);
      }
    }
    out[`${name} ms p50/p95`] = `${percentile(ms, 0.5).toFixed(1)} / ${percentile(ms, 0.95).toFixed(1)}`;
    out[`${name} cpu p50/p95`] = `${percentile(cp, 0.5).toFixed(1)} / ${percentile(cp, 0.95).toFixed(1)}`;
  }
  out['disk_mb vectors int8 and bits'] = mb(statSync(file).size - base);
  s.close();
  // What a start has to do: open the file and read the bits into memory.
  let kept: Uint32Array | undefined;
  const open = time(() => {
    const db = new DatabaseSync(file);
    kept = new Uint32Array(n * 12);
    for (const r of db.prepare('select n, b from vec').iterate() as Iterable<{ n: number; b: Uint8Array }>)
      kept.set(new Uint32Array(r.b.buffer.slice(r.b.byteOffset, r.b.byteOffset + 48)), r.n * 12);
    db.close();
  });
  out['start: read the bits, ms'] = open.ms.toFixed(0);
  out['memory of the bits, MB'] = mb(kept?.byteLength ?? 0);
  out['memory of float vectors, MB'] = mb(v.byteLength);
} finally {
  clean();
}
console.log(JSON.stringify(out, null, 1));
