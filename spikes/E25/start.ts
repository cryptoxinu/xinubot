import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { HouseEvent } from '@xinu/proto/house';
import { systemClock } from '../../daemon/src/clock.ts';
import { HouseClient } from '../../daemon/src/house/links.ts';
import { type SaidHome, sayHome } from '../../daemon/src/house/local/home-news.ts';
import { serveSecrets } from '../../daemon/src/house/local/secrets.ts';
import type { SecretSide } from '../../daemon/src/house/ports.ts';
import { SANDBOX, houseProfile, nodeHere } from './profile.ts';

/** As `simulated-host.ts` starts the build. */
export const FLAGS = [
  ...['--max-semi-space-size=1', '--max-old-space-size=96', '--single-threaded-gc'],
  ...['--optimize-for-size', '--lite-mode'],
];
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const say = (what: string, o: object = {}): void => console.log(`E25 ${what} ${JSON.stringify(o)}`);
export const round = (n: number, to = 1): number => Number(n.toFixed(to));
export async function until(what: string, holds: () => boolean, ms = 60_000): Promise<number> {
  const from = performance.now();
  while (!holds()) {
    if (performance.now() - from > ms) throw new Error(`not within ${ms / 1000} s: ${what}`);
    await pause(20);
  }
  return performance.now() - from;
}

export function memorySecrets(): SecretSide {
  const held = new Map<string, Uint8Array>();
  return {
    secretStore: (name, value) => Promise.resolve(void held.set(name, Uint8Array.from(value))),
    secretRead: (name) => Promise.resolve(held.get(name) ?? null),
  };
}

export interface Running {
  pid: number;
  child: ChildProcess;
  client: HouseClient;
  events: { at: number; e: HouseEvent | { event: 'ready' } }[];
  /** From the start of the process to its word. */
  readyMs: number;
  /** What it wrote into its log. */
  said: () => string;
  exit: Promise<{ code: number | null; signal: string | null }>;
}

/** Starts the bundled program, inside the profile when one is wanted. */
export async function startHouse(o: {
  program: string;
  dir: string;
  args: readonly string[];
  secrets: SecretSide;
  /** What stands in the place of Xinu Host says it at the start and every 30 seconds. */
  home?: () => SaidHome;
  sandbox?: { loopback: boolean; more?: readonly string[] };
  flags?: readonly string[];
}): Promise<Running> {
  const node = nodeHere();
  const own = [...(o.flags ?? FLAGS), o.program, '--dir', o.dir, ...o.args];
  const from = performance.now();
  const [command, args] =
    o.sandbox === undefined
      ? [node.program, own]
      : [
          SANDBOX,
          [
            '-p',
            houseProfile({ ...node, files: [o.program], dir: o.dir, ...o.sandbox }),
            node.program,
            ...own,
          ],
        ];
  const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], env: {}, cwd: '/' });
  let log = '';
  child.stderr?.on('data', (d: Buffer) => (log = (log + d.toString('utf8')).slice(-20_000)));
  const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  const [stream, secrets] = [child.stdio[3], child.stdio[4]] as unknown as [Duplex, Duplex];
  serveSecrets(secrets, o.secrets);
  const { home } = o;
  if (home !== undefined) {
    sayHome(secrets, home());
    const again = setInterval(() => sayHome(secrets, home()), 30_000);
    void exit.then(() => clearInterval(again));
  }
  stream.on('error', () => undefined);
  const events: Running['events'] = [];
  const client = new HouseClient({
    channel: { stream, onEnd: (fn) => void exit.then(fn) },
    clock: systemClock,
    log: { info: () => undefined, error: (event, e) => say('client', { event, e: String(e) }) },
    onEvent: (e) => void events.push({ at: performance.now(), e }),
    onEnd: () => undefined,
  });
  let isGone = false;
  void exit.then(() => (isGone = true));
  await until('it is ready', () => events.some((x) => x.e.event === 'ready') || isGone, 60_000);
  if (isGone) throw new Error(`it ended at its start: ${JSON.stringify(await exit)}\n${log.slice(-3000)}`);
  const readyMs = (events.find((x) => x.e.event === 'ready')?.at ?? 0) - from;
  return { pid: child.pid ?? 0, child, client, events, readyMs, said: () => log, exit };
}

/** The bundles are built once, as a release has them. */
export const programIn = (out: string): string => join(out, 'xinu-house.mjs');
