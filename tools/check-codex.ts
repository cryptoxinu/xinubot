/**
 * Whoever raises the pinned version of OpenAI's program (`codex-pins.json`) runs this on a runner, never on a Mac with a
 * sign-in. It lays the pinned packages down with the installer that ships and says what their trees come to, then starts
 * the real program of this machine, with nobody signed in, and holds it to the same look at its tools that comes before
 * every talk. Exit 0: the pins are whole and the lock holds.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { systemClock } from '../daemon/src/clock.ts';
import { createLogger } from '../daemon/src/log.ts';
import { PatternRedactor } from '../daemon/src/redact/pattern-redactor.ts';
import {
  type Pins,
  installPinned,
  programEntry,
  thisPlatform,
} from '../daemon/src/runtime/claude-plan/install.ts';
import { CODEX_PINS } from '../daemon/src/runtime/codex-plan/index.ts';
import { modelsOf } from '../daemon/src/runtime/codex-plan/models.ts';
import { Program, type StartProgram } from '../daemon/src/runtime/codex-plan/program.ts';
import { argumentsOf, environmentOf, settingsFile } from '../daemon/src/runtime/codex-plan/settings.ts';
import type { JobResult } from '../daemon/src/tools/shell/runner.ts';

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

/** The program of this machine, outside a sandbox: a runner has none, and nothing of anybody's lies on it. */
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
      exit.resolve({ status: 'exited', exitCode: exitCode ?? -1, output: '', durationMs: 0 }),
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

try {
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
    const parts = { start: direct(program), clock, log, version: pins.programVersion };
    const signal = new AbortController().signal;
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
    } finally {
      await up.end();
    }
  }
  if (!isGood) process.exitCode = 1;
} finally {
  await rm(base, { recursive: true, force: true });
}
