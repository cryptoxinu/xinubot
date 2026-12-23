/** The embedder as a child process: cold start, memory, one question, and what recall does when it is gone. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { Llama, MODELS } from './embed.ts';
import { percentile } from './metrics.ts';
import { recall } from './recall.ts';

const [dir = '', name = 'granite-97m', gpu = '0'] = process.argv.slice(2);
const model = MODELS.find((m) => m.name === name);
if (model === undefined) throw new Error('no such model');
const args = [
  '--embedding',
  '--pooling',
  model.pooling,
  '-ngl',
  gpu,
  '-c',
  '512',
  '-np',
  '1',
  '-b',
  '512',
  '-ub',
  '512',
  '-t',
  '4',
  ...(gpu === '0' ? ['--device', 'none'] : []),
];
const ps = (pid: number, key: string): string =>
  execFileSync('/bin/ps', ['-o', `${key}=`, '-p', String(pid)])
    .toString()
    .trim();
const text = [{ n: 1, score: 1 }];
const more = [{ n: 2, score: 1 }];
const out: Record<string, unknown> = { model: name, gpu: gpu !== '0' };
const ask = async (label: string, l: Llama, ms = 120): Promise<void> => {
  const t = performance.now();
  const r = await recall(
    'when does the lease end',
    () => text,
    () => more,
    (q) => l.embed([q], model.dim),
    ms,
  );
  out[label] = `${r.by} after ${(performance.now() - t).toFixed(0)} ms`;
};
const l = new Llama(18490);
try {
  const starts: number[] = [];
  for (let k = 0; k < 3; k++) {
    await l.start(join(dir, 'dl', model.file), args);
    await l.embed(['warm'], model.dim);
    starts.push(l.startedMs);
    if (k < 2) await l.stop();
  }
  out['cold start ms, three times'] = starts.map((x) => x.toFixed(0)).join(' ');
  const ms: number[] = [];
  for (let k = 0; k < 60; k++) {
    const t = performance.now();
    await l.embed([`what did number ${k} say about the lease of the summer house`], model.dim);
    ms.push(performance.now() - t);
  }
  out['one question ms p50/p95'] = `${percentile(ms, 0.5).toFixed(1)} / ${percentile(ms, 0.95).toFixed(1)}`;
  // `nice` has replaced itself with the server, so this is the server's own process.
  out['resident MB after use'] = Math.round(Number(ps(l.pid, 'rss')) / 1024);
  const t0 = ps(l.pid, 'time');
  await new Promise((r) => setTimeout(r, 3000));
  out['processor time while idle for 3 s'] = `${t0} to ${ps(l.pid, 'time')}`;
  await ask('ready', l);
  process.kill(l.pid, 'SIGSTOP');
  await ask('hung', l);
  process.kill(l.pid, 'SIGCONT');
  process.kill(l.pid, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 100));
  await ask('killed', l);
} finally {
  await l.stop();
}
const missing = new Llama(18491);
const failed = await missing.start(join(dir, 'dl', 'nothing.gguf'), args).then(
  () => 'started',
  (e: unknown) => String(e),
);
out['model file missing'] = failed;
await ask('missing', missing);
console.log(JSON.stringify(out, null, 1));
