import { randomInt } from 'node:crypto';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { type Server, createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex, Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import { FakeHelper } from './fake-helper.ts';
import { killOnEnd } from './on-end.ts';

const MAIN = join(import.meta.dirname, '../../src/main.ts');

export interface Program {
  process: ChildProcess;
  /** The Xinu Host that started it. */
  helper: FakeHelper;
  /** What it logged. */
  lines: string[];
  /** Resolves with the first line of the log, or of the output, that holds this. */
  says(words: string): Promise<string>;
  ended: Promise<number | null>;
  /** Opens a pairing at the Mac and gives the text of the QR code. */
  pair(): Promise<string>;
}

/** What the Mac of each data folder holds, which outlives a daemon: it is the same one after a restart. */
const macs = new Map<string, Pick<FakeHelper, 'secrets' | 'memory'>>();

/**
 * The daemon as a program of its own, from the source or from a bundle, as Xinu Host starts it. Without a port it can be
 * reached over its socket alone.
 */
export function program(
  t: TestContext,
  root: string,
  port: number | null,
  o: { main?: string; flags?: string[] } = {},
): Program {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  const args = [...(o.flags ?? []), o.main ?? MAIN, '--data', root];
  if (port !== null) args.push('--port', String(port));
  const p = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  killOnEnd(t, p);
  const before = macs.get(root);
  const helper = new FakeHelper({
    ...{ fixtures: {}, stream: p.stdio[3] as Duplex },
    secrets: Object.fromEntries(before?.secrets ?? []),
    ...(before === undefined ? {} : { memory: before.memory }),
  });
  macs.set(root, helper);
  const lines: string[] = [];
  const waiting = new Set<{ words: string; found: (line: string) => void }>();
  for (const stream of [p.stdout, p.stderr] as Readable[]) {
    createInterface(stream).on('line', (line) => {
      lines.push(line);
      for (const w of waiting) if (line.includes(w.words)) w.found(line);
    });
  }
  const ended = once(p, 'close').then(() => p.exitCode);
  const says = (words: string): Promise<string> => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    waiting.add({ words, found: resolve });
    void ended.then(() => reject(new Error(`the daemon ended before it said ${words}: ${lines.join('\n')}`)));
    return promise;
  };
  return {
    ...{ process: p, helper, lines, ended, says },
    pair: async () => (await helper.call('daemon.pairing_begin', {})).qr,
  };
}

/** A port is given out from the first so many above it, and the port that claims it lies so many higher. */
const [FIRST_PORT, CLAIM] = [18_000, 7_000];
/**
 * A port that stays free for the program under test, also while a test starts that again. All lie below the ports that
 * the system gives to a connection or to a listener on port 0 (from 32768 on Linux, from 49152 on a Mac), which a test
 * beside it may get. Test files are processes of their own and draw at the same time: whoever draws holds the claim to
 * its port for as long as it lives, and only who has the claim looks at the port at all.
 */
export async function freePort(from = FIRST_PORT, to = FIRST_PORT + CLAIM): Promise<number> {
  for (;;) {
    const port = randomInt(from, to);
    const claim = await listenerOn(port + CLAIM);
    if (claim === null) continue;
    const probe = await listenerOn(port);
    // Without the claim another one could have it from here on. It ends with this process and keeps none alive.
    if (probe !== null) claim.unref();
    await closed(probe ?? claim);
    if (probe !== null) return port;
  }
}
/** Null when another program has the port. */
function listenerOn(port: number): Promise<Server | null> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? resolve(null) : reject(e)));
    server.listen({ port, host: '127.0.0.1' }, () => resolve(server));
  });
}
const closed = (server: Server): Promise<void> =>
  new Promise((resolve) => void server.close(() => resolve()));
