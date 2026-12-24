import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { TestContext } from 'node:test';

const MAIN = join(import.meta.dirname, '../../src/main.ts');

export interface Program {
  process: ChildProcess;
  /** What it logged. */
  lines: string[];
  /** Resolves with the first line of the log, or of the output, that holds this. */
  says(words: string): Promise<string>;
  ended: Promise<number | null>;
  /** Opens a pairing at the local console and gives the text of the QR code. */
  pair(): Promise<string>;
}

/** The daemon as a program of its own, from the source or from a bundle, as Xinu Host starts it. */
export function program(
  t: TestContext,
  root: string,
  port: number,
  o: { main?: string; flags?: string[] } = {},
): Program {
  const env = { ...process.env };
  delete env['NODE_TEST_CONTEXT'];
  const args = [...(o.flags ?? []), o.main ?? MAIN, '--data', root, '--port', String(port)];
  const p = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => p.kill('SIGKILL'));
  const lines: string[] = [];
  const waiting = new Set<{ words: string; found: (line: string) => void }>();
  for (const stream of [p.stdout, p.stderr]) {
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
    ...{ process: p, lines, ended, says },
    pair() {
      const qr = says('daemonKeyHash');
      p.stdin.write('pair\n');
      return qr;
    },
  };
}

/** A port that was free a moment ago. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}
