import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageOf } from '../../daemon/test/house/support/usage.ts';
import { simulatedHouse } from '../../fakes/house/index.ts';
import { buildBundles } from '../../tools/src/build.ts';
import { FLAGS, type Running, memorySecrets, pause, programIn, round, say, startHouse } from './start.ts';

/**
 * Where the cost at rest comes from, with 40 devices of which none changes: what comes in, what the switches of Node make of
 * it, and in which functions the time goes.
 *   node idle.ts [<devices> [<seconds>]]
 */
const [DEVICES, SECONDS] = [Number(process.argv[2] ?? 40), Number(process.argv[3] ?? 60)];
const root = mkdtempSync(join(tmpdir(), 'e25-idle-'));
process.once('exit', () => rmSync(root, { recursive: true, force: true }));
const [out, dir, profiles] = [join(root, 'out'), join(root, 'house'), join(root, 'profiles')];
mkdirSync(dir, { mode: 0o700 });
await buildBundles({
  ...{ kind: 'release', outDir: out },
  programs: [{ entry: 'daemon/src/house/local/main.ts', out: 'xinu-house.mjs' }] as never,
});
const secrets = memorySecrets();
const home = await simulatedHouse();
const start = (flags: readonly string[]): Promise<Running> =>
  startHouse({ ...{ program: programIn(out), dir, args: ['--hub', String(home.hub.port)], secrets, flags } });
const isBack = async (r: Running): Promise<void> => {
  const count = async (): Promise<number> =>
    (await r.client.ask('describe', {}, 20_000)).reach.filter((x) => x.state === 'ok').length;
  const from = performance.now();
  while ((await count()) < DEVICES) {
    if (performance.now() - from > 60_000) throw new Error('not all are back');
    await pause(200);
  }
};
const end = async (r: Running): Promise<void> => {
  r.child.kill('SIGTERM');
  await r.exit;
};

let r = await start(FLAGS);
for (let i = 0; i < DEVICES; i++) {
  const lamp = await home.lamp(`Lamp ${i}`);
  await r.client.ask('pair', { proof: { code: lamp.square } }, 95_000);
}
await end(r);

const without = (...names: string[]): string[] => FLAGS.filter((f) => !names.includes(f));
for (const [what, flags] of [
  ['as it is started', FLAGS],
  ['without --lite-mode', without('--lite-mode')],
  ['without --lite-mode and --optimize-for-size', without('--lite-mode', '--optimize-for-size')],
] as const) {
  r = await start(flags);
  await isBack(r);
  // What a start sets going is over then.
  await pause(30_000);
  const [was, heard, told, from] = [usageOf(r.pid), home.hub.said.length, r.events.length, performance.now()];
  await pause(SECONDS * 1000);
  const [is, ms] = [usageOf(r.pid), performance.now() - from];
  say(`${DEVICES} at rest, ${what}`, {
    percent: round(((is.cpu - was.cpu) / ms) * 100, 2),
    mb: round(is.rss),
    groupDatagramsAMinute: round(((home.hub.said.length - heard) / ms) * 60_000),
    eventsToXinudAMinute: round(((r.events.length - told) / ms) * 60_000),
  });
  await end(r);
}

interface Profile {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[];
  samples: number[];
  timeDeltas: number[];
}
r = await start([...FLAGS, '--cpu-prof', '--cpu-prof-interval=500', `--cpu-prof-dir=${profiles}`]);
await isBack(r);
await pause(30_000);
await pause(SECONDS * 1000);
await end(r);
const file = readdirSync(profiles)[0];
if (file === undefined) throw new Error('no profile was written');
const profile = JSON.parse(readFileSync(join(profiles, file), 'utf8')) as Profile;
const total = profile.timeDeltas.reduce((a, b) => a + b, 0);
// The last part alone, less the second in which it ended.
const [first, last] = [total - (SECONDS + 1) * 1e6, total - 1e6];
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const parent = new Map(profile.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id] as const)));
const nameOf = (id: number): string => {
  const f = byId.get(id)?.callFrame;
  return f === undefined ? '?' : `${f.functionName || '(anonymous)'}:${f.lineNumber + 1}`;
};
const [self, whole] = [new Map<string, number>(), new Map<string, number>()];
let [at, busy] = [0, 0];
profile.samples.forEach((id, i) => {
  const us = profile.timeDeltas[i] ?? 0;
  at += us;
  if (at < first || at > last || /^\((idle|root)\)/.test(nameOf(id))) return;
  busy += us;
  self.set(nameOf(id), (self.get(nameOf(id)) ?? 0) + us);
  const seen = new Set<string>();
  for (let n: number | undefined = id; n !== undefined; n = parent.get(n)) seen.add(nameOf(n));
  for (const n of seen) whole.set(n, (whole.get(n) ?? 0) + us);
});
const top = (of: Map<string, number>, n: number): string[] =>
  [...of].sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, us]) => `${round(us / 1000)} ms ${name}`);
say('at rest, busy in all', { ms: round(busy / 1000), ofSeconds: SECONDS });
for (const l of top(self, 25)) console.log(`E25   itself ${l}`);
for (const l of top(whole, 45)) console.log(`E25   with what it calls ${l}`);
await home.close();
process.exit(0);
