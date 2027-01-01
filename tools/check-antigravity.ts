/**
 * Whoever raises the pinned version of Google's program (`antigravity-pins.json`) runs this on a Mac runner, never on a
 * Mac with a sign-in, beside the look at its tools (`spikes/E2`). It lays the pinned packages down with the installer that
 * ships and says what their trees come to. Then it starts the real program of this machine as the daemon does, in the real
 * sandbox, with nobody signed in and a way out that notes every host and lets nothing through: who is signed in, which
 * models there are, a sign-in with a code that is made up, a talk, and a sign-out. Exit 0: all of it went as the daemon
 * expects, and it asked for no host that is not on our list.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { systemClock } from '../daemon/src/clock.ts';
import { createLogger } from '../daemon/src/log.ts';
import { PatternRedactor } from '../daemon/src/redact/pattern-redactor.ts';
import { ANTIGRAVITY_PINS } from '../daemon/src/runtime/antigravity-plan/index.ts';
import { sandboxed } from '../daemon/src/runtime/antigravity-plan/process.ts';
import type { StartProgram } from '../daemon/src/runtime/antigravity-plan/session.ts';
import { HOSTS, type Purpose, SIGN_IN_HOST } from '../daemon/src/runtime/antigravity-plan/settings.ts';
import {
  type Pins,
  checkInstalledFast,
  installPinned,
  programEntry,
  thisPlatform,
} from '../daemon/src/runtime/claude-plan/install.ts';
import { developerTools } from '../daemon/src/tools/shell/developer.ts';
import { MacSandbox } from '../daemon/src/tools/shell/runner.ts';
import { ownRuntime } from '../daemon/src/tools/shell/runtime.ts';
import type { EgressProxy } from '../daemon/src/web/egress/proxy.ts';

const say = (words: string): void => void process.stdout.write(`${words}\n`);
const clock = systemClock;
const log = createLogger({ write: say, clock, redactor: new PatternRedactor() });
const base = await realpath(await mkdtemp(join(tmpdir(), 'xinu-antigravity-')));
/** So long may one start take in all. */
const MOST_MS = 45_000;
const MADE_UP = '4/0-a-code-that-nobody-was-given';

let isGood = true;
const holds = (is: boolean, what: string): void => {
  say(`${is ? 'ok' : 'NOT SO'}: ${what}`);
  isGood &&= is;
};

const askedFor = new Set<string>();
const wayOut = createServer((_, a) => void a.writeHead(403).end());
wayOut.on('connect', (q, socket) => {
  askedFor.add(q.url ?? '');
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

function walled(dataDir: string, platform: string, pins: Pins): StartProgram {
  const sandbox = new MacSandbox({ clock, log, developer: developerTools(), runtime: ownRuntime() });
  sandbox.holds(true);
  return sandboxed({
    ...{ log, data: dataDir, jobs: join(dataDir, 'workspaces', '.plans', 'jobs') },
    ...{ sandbox: () => sandbox, sandboxReady: () => Promise.resolve(), proxy: () => refusing },
    installed: () => checkInstalledFast({ dataDir, platform, pins }),
    programIn: (dir) => programEntry(dir, platform, pins),
    loginDir: (account) => join(dataDir, 'runtimes', 'logins', 'antigravity', account),
  });
}

/** One start until it ends by itself. `code`: what it is told once it has named a page. */
async function runs(
  start: StartProgram,
  purpose: Purpose,
  code?: string,
): Promise<{ exit: number | null; out: string }> {
  const { signal } = new AbortController();
  // No tool of ours waits at that port, and nothing is asked of one before somebody is signed in.
  const door =
    purpose.kind === 'talk'
      ? { url: 'http://127.0.0.1:9/', port: 9, secret: 'made-up', tools: ['desk'] }
      : null;
  const up = await start({ account: 'check', purpose, door, signal });
  let out = '';
  let isTold = false;
  const { stdin, stdout, stderr, exited } = up.child;
  const hear = (part: Buffer): void => {
    out += part.toString('utf8');
    if (code === undefined || isTold || !/https:\/\/\S+\s/.test(out)) return;
    isTold = true;
    stdin.write(`${code}\n`);
  };
  stdout.on('data', hear);
  stderr.on('data', hear);
  stdin.on('error', () => undefined);
  if (code === undefined && purpose.kind !== 'talk') stdin.end();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), MOST_MS);
  });
  const end = await Promise.race([exited, late]);
  clearTimeout(timer);
  await up.end();
  const exit = end?.status === 'exited' ? (end.exitCode ?? null) : null;
  say(`## ${purpose.kind}: ended with ${exit ?? `nothing (${end?.status ?? 'too late'})`}`);
  say(out.trim().replaceAll(base, '<trial>').slice(0, 1200));
  return { exit, out };
}

async function look(dataDir: string, platform: string, pins: Pins): Promise<void> {
  const start = walled(dataDir, platform, pins);
  const since = Math.floor(Date.now() / 1000);
  holds((await runs(start, { kind: 'status' })).exit === 1, 'nobody is signed in, and it says so by 1');
  holds((await runs(start, { kind: 'models' })).exit === 1, 'without a sign-in it lists no models');
  const signIn = await runs(start, { kind: 'sign_in' }, MADE_UP);
  const page = URL.parse(/(https:\/\/\S+)\s/.exec(signIn.out)?.[1] ?? '');
  holds(page?.host === SIGN_IN_HOST, 'the page is Google’s own');
  holds(signIn.exit === 1, 'a code that is made up signs nobody in');
  holds((await runs(start, { kind: 'status' })).exit === 1, 'and nobody is signed in after it');
  const talk = await runs(start, { kind: 'talk', model: 'gemini-3.8-flash-high' });
  holds(talk.exit !== null && !talk.out.includes('"init"'), 'a talk ends by itself before its first line');
  holds(/authentication required/i.test(talk.out), 'and says why');
  await runs(start, { kind: 'sign_out' });
  const known = new Set([...HOSTS, 'play.googleapis.com'].map((h) => `${h}:443`));
  say(`it asked for: ${[...askedFor].join(', ') || 'nothing'}`);
  holds(
    [...askedFor].every((h) => known.has(h)),
    'it asked for no host beside ours and that of its reports, which stays closed',
  );
  const left = await readdir(join(dataDir, 'workspaces', '.plans', 'jobs'));
  holds(left.length === 0, 'nothing is left of its starts');
  const said = execFileSync(
    '/usr/bin/log',
    ['show', '--start', `@${since}`, '--style', 'compact', '--predicate', 'sender == "Sandbox"'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 ** 2 },
  );
  const refused = new Set([...said.matchAll(/Sandbox: antigravity\(\d+\) (.+)$/gm)].map(([, what]) => what));
  say(
    `the sandbox refused: ${[...refused].join('; ').replaceAll(base, '<trial>').slice(0, 3000) || 'nothing'}`,
  );
}

try {
  await new Promise<void>((done) => wayOut.listen(0, '127.0.0.1', done));
  const pins: Pins = ANTIGRAVITY_PINS;
  for (const { platform } of pins.packages) {
    if (platform === undefined) continue;
    const dataDir = join(base, platform);
    // Without the digests, so that this can say what they are.
    const { digests, ...open } = pins;
    const fetched = await installPinned({
      ...{ dataDir, platform, pins: open },
      fetch: async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer()),
    });
    const { digest } = JSON.parse(await readFile(join(fetched.dir, 'xinu-install.json'), 'utf8')) as {
      digest: string;
    };
    holds(digests?.[platform] === digest, `${platform}: the tree is ${digest}`);
    if (platform === thisPlatform() && process.platform === 'darwin') await look(dataDir, platform, open);
  }
  if (!isGood) process.exitCode = 1;
} finally {
  wayOut.close();
  await rm(base, { recursive: true, force: true });
}
