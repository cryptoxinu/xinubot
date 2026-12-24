/**
 * Time, memory and disk at one size: `node run-scale.ts <folder> <rows>`. Vectors are random here, since time does not
 * depend on their values. Gives elapsed time and the processor time of this process, as the machine may be busy.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { percentile } from './metrics.ts';
import { Rng } from './rng.ts';
import { Store, dateRange, type Lexical } from './store.ts';
import { fuse, rescore, scanBits, scanBytes, scanFloat, toBits, toBytes } from './vectors.ts';
import { TODAY, buildWorld } from './world.ts';

const [dir = '', rows = '5000', awake] = process.argv.slice(2);
const DIM = 384;
const SHORT = 128;
const mb = (b: number): number => Math.round(b / 1e5) / 10;
const cpu = (): number => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};
const time = (f: () => unknown): { ms: number; cpu: number } => {
  const t = performance.now();
  const c = cpu();
  f();
  return { ms: performance.now() - t, cpu: cpu() - c };
};
const rss = (): number => mb(process.memoryUsage().rss);
const out: Record<string, unknown> = {};

/** What a fresh process holds: before, with the short vectors in memory, and after it let go of them. */
function asDaemon(file: string, n: number): void {
  out['process alone, MB'] = rss();
  const db = new DatabaseSync(file);
  db.exec('pragma cache_size=-8000');
  let short: Int8Array | undefined;
  const open = time(() => {
    short = new Int8Array(n * SHORT);
    for (const r of db.prepare('select n, s from short').iterate() as Iterable<{ n: number; s: Uint8Array }>)
      short.set(r.s, r.n * SHORT);
  });
  out['start: read the short vectors, ms'] = open.ms.toFixed(0);
  out['with the short vectors, MB'] = rss();
  short = undefined;
  db.close();
  (globalThis as { gc?: () => void }).gc?.();
  out['after letting go, MB'] = rss();
}

function measure(): void {
  const w = buildWorld(Number(rows));
  const n = w.items.length;
  const large = n > 60_000;
  out['rows'] = n;
  out['load at start'] = loadavg()[0]?.toFixed(0);
  const file = join(dir, 'run', `scale-${process.pid}.db`);
  const clean = (): void => {
    for (const e of ['', '-wal', '-shm']) rmSync(file + e, { force: true });
  };
  try {
    let base = 0;
    for (const indexes of (large ? [[], ['plain']] : [[], ['l12'], ['plain'], ['tri']]) as Lexical[][]) {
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
    s.db.exec('pragma wal_checkpoint(truncate)');
    const before = statSync(file).size;
    // One message more, in its own transaction, as when it arrives.
    const add = s.db.prepare(`insert into plain_fts(rowid, head, text) values (?,?,?)`);
    const inserts: number[] = [];
    for (let k = 0; k < 50; k++)
      inserts.push(time(() => add.run(n + k, 'Re: something', w.items[k]?.text ?? '')).ms);
    out['index_one_ms p50/p95'] =
      `${percentile(inserts, 0.5).toFixed(2)} / ${percentile(inserts, 0.95).toFixed(2)}`;

    const rng = new Rng(5);
    const v = new Float32Array((large ? 50_000 : n) * DIM);
    for (let i = 0; i < v.length; i++) v[i] = (rng.next() - 0.5) * 0.17;
    // A large store repeats 50,000 vectors: the work is the same and the test needs less memory.
    const some = toBytes(v);
    const bytes = (i: number): Int8Array =>
      some.subarray((i % (v.length / DIM)) * DIM, ((i % (v.length / DIM)) + 1) * DIM);
    const short = new Int8Array(n * SHORT);
    s.db.exec(
      'create table vec(n integer primary key, v blob); create table short(n integer primary key, s blob); begin',
    );
    const put = s.db.prepare('insert into vec values (?,?)');
    const putShort = s.db.prepare('insert into short values (?,?)');
    for (let i = 0; i < n; i++) {
      const b = bytes(i);
      short.set(b.subarray(0, SHORT), i * SHORT);
      put.run(i, new Uint8Array(b.buffer, b.byteOffset, DIM));
      putShort.run(i, new Uint8Array(short.buffer, i * SHORT, SHORT));
    }
    s.db.exec('commit; pragma wal_checkpoint(truncate)');
    out['disk_mb vectors, whole numbers, and the short ones apart'] = mb(statSync(file).size - before);
    const allowed = { work: [] as number[], personal: [] as number[] };
    for (const [i, x] of w.items.entries())
      if (x.validTo === '') allowed[x.scope === 'space:work' ? 'work' : 'personal'].push(i);
    const lists = { work: Uint32Array.from(allowed.work), personal: Uint32Array.from(allowed.personal) };
    const get = s.db.prepare('select v from vec where n=?');
    const load = (i: number): Int8Array => {
      const b = (get.get(i) as { v: Uint8Array }).v;
      return new Int8Array(b.buffer, b.byteOffset, b.byteLength);
    };
    const bits = large ? undefined : toBits(v, DIM);
    const qs = w.questions.filter((_, i) => i % 9 === 0);
    const near = (q: (typeof qs)[number], x: Float32Array) =>
      rescore(scanBytes(short, SHORT, SHORT, toBytes(x), lists[q.space], 200), x, load, 60);
    const tests: Record<string, (q: (typeof qs)[number], x: Float32Array, xb: Uint32Array) => unknown> = {
      'L12 as written': (q) => s.replaceClosed(s.l12(q), q.space),
      'better query': (q) => s.focused(q, 60, dateRange(q.text, TODAY), 'plain_fts'),
      ...(bits === undefined
        ? {}
        : {
            'float scan': (q, x) => scanFloat(v, DIM, x, lists[q.space], 100),
            'sign bits, then 200 exact': (q, x, xb) =>
              rescore(scanBits(bits, DIM / 32, xb, lists[q.space], 200), x, load, 60),
          }),
      '128 whole numbers, then 200 exact': near,
      'hybrid without the question to embed': (q, x) =>
        s.replaceClosed(
          fuse([
            { hits: s.focused(q, 60, dateRange(q.text, TODAY), 'plain_fts'), weight: 1 },
            { hits: near(q, x), weight: 1 },
          ]).slice(0, 10),
          q.space,
        ),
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
      out[`${name}, ms p50/p95 (processor)`] =
        `${percentile(ms, 0.5).toFixed(1)} / ${percentile(ms, 0.95).toFixed(1)} (${percentile(cp, 0.5).toFixed(1)} / ${percentile(cp, 0.95).toFixed(1)})`;
    }
    s.close();
    const child = spawnSync(
      process.execPath,
      ['--expose-gc', import.meta.filename, file, String(n), 'awake'],
      { encoding: 'utf8' },
    );
    Object.assign(out, JSON.parse(child.stdout) as object);
    out['load at end'] = loadavg()[0]?.toFixed(0);
  } finally {
    clean();
  }
}
if (awake === undefined) measure();
else if (existsSync(dir)) asDaemon(dir, Number(rows));
console.log(JSON.stringify(out, null, 1));
