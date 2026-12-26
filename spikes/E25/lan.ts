import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { placeHere } from './place.ts';
import { memorySecrets, pause, programIn, round, say, startHouse, until } from './start.ts';

/**
 * The house process as a release starts it, on a real interface of this computer, with simulated lamps in a program
 * beside it: found by Bonjour's own group, added, switched, and back after a kill. With --sandbox the process is in its profile, without any loopback.
 */
const { values } = parseArgs({
  options: { sandbox: { type: 'boolean', default: false }, families: { type: 'string', default: '4,6' } },
});
const families = values.families.split(',').map(Number) as (4 | 6)[];
const here = import.meta.dirname;
const repo = join(here, '..', '..');
const { build } = createRequire(join(repo, 'tools/package.json'))('esbuild') as typeof import('esbuild');
const root = mkdtempSync(join(tmpdir(), 'e25-lan-'));
let lamps: ChildProcess | null = null;
process.once('exit', () => {
  lamps?.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
});
await build({
  entryPoints: {
    'xinu-house': join(repo, 'daemon/src/house/local/main.ts'),
    'lan-devices': join(here, 'lan-devices.ts'),
  },
  ...{ outdir: root, outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm' },
  ...{ target: 'node26', logLevel: 'warning', nodePaths: [join(repo, 'daemon/node_modules')] },
  banner: {
    js: "import { createRequire as xinuRequire } from 'node:module';\nconst require = xinuRequire(import.meta.url);",
  },
  define: { __XINU_BUILD_KIND__: '"release"', __XINU_COMMIT__: '"spike"' },
});
const dir = join(root, 'house');
mkdirSync(dir, { mode: 0o700 });

lamps = spawn(process.execPath, [join(root, 'lan-devices.mjs'), values.families], {
  stdio: ['pipe', 'pipe', 'inherit'],
});
const codes: string[] = [];
createInterface({ input: lamps.stdout as never }).on('line', (l) => void codes.push((JSON.parse(l) as { code: string }).code));

const start = () =>
  startHouse({
    ...{ program: programIn(root), dir, args: [], secrets },
    home: () => placeHere(undefined, families),
    ...(values.sandbox ? { sandbox: { loopback: false } } : {}),
  });
const secrets = memorySecrets();
let r = await start();
say('on a real interface: started', { readyMs: round(r.readyMs), sandbox: values.sandbox, families: values.families });
try {
  lamps.stdin?.write('3\n');
  await until('the lamps are there', () => codes.length === 3, 30_000);
  // Only what is ours is counted: what else announces itself on this network is nobody's business.
  const found = (): number =>
    r.events.filter((x) => x.e.event === 'candidate' && x.e.candidate.sign === 'matter_new').length;
  say('found by listening', {
    ms: round(await until('a lamp is found', () => found() > 0, 30_000).catch(() => -1)),
  });
  const parts: string[] = [];
  for (const code of codes) {
    const from = performance.now();
    const paired = await r.client.ask('pair', { proof: { code } }, 95_000);
    parts.push(...paired.devices.flatMap((d) => d.parts.map((p) => p.id)));
    say('added', { ms: round(performance.now() - from) });
  }
  const acts = async (what: string): Promise<void> => {
    const [took, ends] = [[] as number[], {} as Record<string, number>];
    for (let i = 0; i < 60; i++) {
      const from = performance.now();
      const { result } = await r.client.ask(
        'act',
        { part: parts[i % 3] as never, ability: 'power', value: i % 6 < 3 ? 'on' : 'off', deadlineMs: 5_000 },
        10_000,
      );
      ends[result] = (ends[result] ?? 0) + 1;
      took.push(performance.now() - from);
      await pause(50);
    }
    took.sort((a, b) => a - b);
    say(what, { ends, medianMs: round(took[30] ?? 0), p95Ms: round(took[57] ?? 0) });
  };
  await acts('60 acts');
  r.child.kill('SIGKILL');
  await r.exit;
  r = await start();
  const from = performance.now();
  for (;;) {
    const { reach } = await r.client.ask('describe', {}, 10_000);
    if (reach.length === 3 && reach.every((x) => x.state === 'ok')) break;
    if (performance.now() - from > 60_000) throw new Error('the lamps did not come back');
    await pause(50);
  }
  say('back after a kill', { readyMs: round(r.readyMs), allBackMs: round(performance.now() - from) });
  await acts('60 acts after it');
} catch (e) {
  say('FAILED on a real interface', { e: String(e), said: r.said().slice(-3000) });
  process.exitCode = 1;
}
r.child.kill('SIGTERM');
say('ended', await r.exit);
lamps.stdin?.end();
await pause(500);
process.exit();
