/**
 * Whoever raises the pinned version of OpenAI's program (`codex-pins.json`) runs this on a runner, never on a Mac with a
 * sign-in. It lays the pinned packages down with the installer that ships and says what their trees come to, then starts
 * the real program of this machine, with nobody signed in, and holds it to the same look at its tools that comes before
 * every talk. On a Mac it starts it as the daemon does, in the real sandbox, with a way out that notes every host and
 * lets nothing through, and says what the sandbox has refused. Exit 0: the pins are whole and the lock holds.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { systemClock } from '../daemon/src/clock.ts';
import { createLogger } from '../daemon/src/log.ts';
import { PatternRedactor } from '../daemon/src/redact/pattern-redactor.ts';
import {
  type Pins,
  checkInstalledFast,
  installPinned,
  programEntry,
  thisPlatform,
} from '../daemon/src/runtime/claude-plan/install.ts';
import { CODEX_PINS } from '../daemon/src/runtime/codex-plan/index.ts';
import { modelsOf } from '../daemon/src/runtime/codex-plan/models.ts';
import { Program, type StartProgram } from '../daemon/src/runtime/codex-plan/program.ts';
import { sandboxed } from '../daemon/src/runtime/codex-plan/process.ts';
import {
  HOSTS,
  argumentsOf,
  environmentOf,
  settingsFile,
} from '../daemon/src/runtime/codex-plan/settings.ts';
import { developerTools } from '../daemon/src/tools/shell/developer.ts';
import { type JobResult, MacSandbox } from '../daemon/src/tools/shell/runner.ts';
import { ownRuntime } from '../daemon/src/tools/shell/runtime.ts';
import type { EgressProxy } from '../daemon/src/web/egress/proxy.ts';

/** The runners of this repository. It is no platform of ours, so only this check knows it. */
const RUNNER = {
  name: '@openai/codex-linux-x64',
  version: '0.180.0',
  tarball: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-x64.tgz',
  integrity:
    'sha512-J4NDVus5omTCK+onN+a8KFUcXmP2ddc3FB/FPikrGQfIU5eJyMZ/5gu5bvp49+9pbbvx2YwO6VDMqmT+arcyQg==',
  platform: 'linux-x64',
};
const RUNNER_PROGRAM = 'vendor/x86_64-unknown-linux-musl/bin/codex';
const TOOLS = ['desk', 'lamp'].map((name) => ({
  ...{ name, description: `The ${name}.` },
  inputSchema: { type: 'object', properties: { operation: { type: 'string' } } },
}));

const say = (words: string): void => void process.stdout.write(`${words}\n`);
const clock = systemClock;
const log = createLogger({ write: say, clock, redactor: new PatternRedactor() });
const base = await mkdtemp(join(tmpdir(), 'xinu-codex-'));

/** The program of this machine, outside a sandbox: a Linux runner has none, and nothing of anybody's lies on it. */
const direct =
  (program: string): StartProgram =>
  async ({ account, check }) => {
    const dir = await mkdtemp(join(base, 'start-'));
    const at = Object.fromEntries(['home', 'work', 'state', 'login'].map((n) => [n, join(dir, n)]));
    const { home = '', work = '', state = '', login = '' } = at;
    for (const d of [home, work, state, login]) mkdirSync(d);
    await writeFile(join(login, 'config.toml'), settingsFile());
    const child = spawn(program, argumentsOf({ state, check: check?.url ?? null }), {
      ...{ cwd: work, env: environmentOf({ home, login }), stdio: 'pipe' },
    });
    const exit = Promise.withResolvers<JobResult>();
    child.stderr.on('data', (b: Buffer) => say(`${account} stderr: ${b.toString().trim()}`));
    child.on('error', exit.reject);
    child.on('exit', (exitCode) =>
      exit.resolve({
        ...{ status: 'exited', exitCode: exitCode ?? -1, output: '', durationMs: 0 },
        used: { memoryBytes: 0, cpuMs: 0 },
      }),
    );
    const kill = async (): Promise<void> => {
      child.kill('SIGKILL');
      await exit.promise;
    };
    const end = async (): Promise<void> => {
      await kill();
      const left = await readdir(dir, { recursive: true });
      say(`it left: ${left.sort().join(', ')}`);
    };
    const { stdin, stdout, stderr } = child;
    return { child: { stdin, stdout, stderr, exited: exit.promise, kill }, cwd: work, end };
  };

/** The hosts that the program asked our way out for. */
const askedFor: string[] = [];
const wayOut = createServer((_, a) => void a.writeHead(403).end());
wayOut.on('connect', (q, socket) => {
  askedFor.push(q.url ?? '');
  socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
});
const refusing: EgressProxy = {
  issue: () => {
    const { port } = wayOut.address() as AddressInfo;
    return Promise.resolve({ id: 'check', host: '127.0.0.1', port, username: 'check', password: 'check' });
  },
  revoke: () => undefined,
  deviceAt: () => Promise.resolve(null),
};

/** The program as the daemon starts it on a Mac. */
function walled(dataDir: string, platform: string, pins: Pins): StartProgram {
  const sandbox = new MacSandbox({ clock, log, developer: developerTools(), runtime: ownRuntime() });
  sandbox.holds(true);
  return sandboxed({
    ...{ log, data: dataDir, jobs: join(dataDir, 'workspaces', '.plans', 'jobs') },
    ...{ sandbox: () => sandbox, sandboxReady: () => Promise.resolve(), proxy: () => refusing },
    installed: () => checkInstalledFast({ dataDir, platform, pins }),
    programIn: (dir) => programEntry(dir, platform, pins),
    loginDir: (account) => join(dataDir, 'runtimes', 'logins', 'codex', account),
  });
}

/** The same, with what the program says beside its answers and how it ended. No words of anybody go into this one. */
const heard =
  (start: StartProgram): StartProgram =>
  async (o) => {
    const up = await start(o);
    up.child.stderr.on('data', (b: Buffer) => say(`stderr: ${b.toString().trim()}`));
    const ended = up.child.exited.then(({ status, exitCode, limit }) =>
      say(`it ended: ${JSON.stringify({ status, exitCode, limit })}`),
    );
    // One that has just gone by itself is not yet known to have, and would count as ended by us.
    const end = async (): Promise<void> => {
      await Promise.race([ended, new Promise((late) => setTimeout(late, 1000))]);
      await up.end();
    };
    return { ...up, end };
  };

/** What the sandbox of this Mac has refused to the program, each once with its count. */
function refusals(since: Date): string[] {
  const start = `@${Math.floor(since.getTime() / 1000)}`;
  const all = execFileSync(
    '/usr/bin/log',
    ['show', '--start', start, '--style', 'compact', '--predicate', 'sender == "Sandbox"'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 },
  );
  const counts = new Map<string, number>();
  for (const [, what = ''] of all.matchAll(/Sandbox: codex\(\d+\) (.+)$/gm))
    counts.set(what, (counts.get(what) ?? 0) + 1);
  return [...counts].map(([what, n]) => `${n}x ${what}`);
}

/** Asks for a code to sign in with, which the closed way out must refuse, and says whether it went that way alone. */
async function staysInside(up: Program): Promise<boolean> {
  const got = await up.line.ask('account/login/start', { type: 'chatgptDeviceCode' }).then(
    () => 'a code',
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  say(`with the way out closed it got: ${got}; it asked for: ${[...new Set(askedFor)].join(', ')}`);
  const known = new Set(HOSTS.map((h) => `${h}:443`));
  return got !== 'a code' && askedFor.includes('auth.openai.com:443') && askedFor.every((h) => known.has(h));
}

try {
  await new Promise<void>((done) => wayOut.listen(0, '127.0.0.1', done));
  const pins: Pins = {
    ...CODEX_PINS,
    packages: [...CODEX_PINS.packages, RUNNER],
    programs: { ...CODEX_PINS.programs, [RUNNER.platform]: RUNNER_PROGRAM },
  };
  const platforms = pins.packages.flatMap((p) => (p.platform === undefined ? [] : [p.platform]));
  let isGood = true;
  for (const platform of platforms) {
    const dataDir = join(base, platform);
    // Without the digests, so that this can say what they are.
    const { digests, ...open } = pins;
    const fetched = await installPinned({
      ...{ dataDir, platform, pins: open },
      fetch: async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer()),
    });
    const record = JSON.parse(await readFile(join(fetched.dir, 'xinu-install.json'), 'utf8')) as {
      digest: string;
      files: Record<string, { size: number }>;
    };
    say(`${platform}: tree ${record.digest}`);
    const pinned = digests?.[platform];
    if (platform !== RUNNER.platform && pinned !== record.digest) {
      isGood = false;
      say(`${platform}: the pins say ${pinned ?? 'nothing'}`);
    }
    for (const [name, { size }] of Object.entries(record.files))
      if (size > 1_000_000) say(`  ${name} ${size}`);
    if (platform !== thisPlatform()) continue;

    const program = programEntry(fetched.dir, platform, pins);
    say(`starting ${relative(base, program)}`);
    const isMac = process.platform === 'darwin';
    const start = isMac ? heard(walled(dataDir, platform, open)) : direct(program);
    const since = new Date();
    const parts = { start, clock, log, version: pins.programVersion };
    const signal = new AbortController().signal;
    try {
      const up = await Program.start(parts, { account: 'check', canCheck: true, signal });
      try {
        say(`signed in: ${JSON.stringify(up.account)}`);
        const models = await modelsOf(up, log);
        say(`models that hold the lock with no tool: ${JSON.stringify(models)}`);
        if (models.length === 0) isGood = false;
        for (const m of models) {
          const { contextTokens } = await up.look(m.id, TOOLS);
          say(
            `${m.id}: it offers our ${TOOLS.length} tools and nothing else; its window is ${contextTokens ?? 'not told'}`,
          );
        }
        if (isMac && !(await staysInside(up))) isGood = false;
      } finally {
        await up.end();
      }
    } finally {
      if (isMac) say(`the sandbox refused: ${refusals(since).join('; ') || 'nothing'}`);
    }
    if (isMac) {
      const left = await readdir(join(dataDir, 'workspaces', '.plans', 'jobs'));
      say(`of its run it left ${left.length} folders`);
      if (left.length > 0) isGood = false;
    }
  }
  if (!isGood) process.exitCode = 1;
} finally {
  wayOut.close();
  await rm(base, { recursive: true, force: true });
}
