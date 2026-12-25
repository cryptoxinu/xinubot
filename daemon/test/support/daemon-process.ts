import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { TestContext } from 'node:test';
import { FakeHelper, type FakeHelperOptions } from './fake-helper.ts';
import { killOnEnd } from './on-end.ts';
import { freePort } from './program.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
const VENDOR_HERE = new URL('./vendor-here.ts', import.meta.url).href;

export interface DaemonProcess {
  child: ChildProcess;
  port: number;
  helper: FakeHelper;
  /** Every line the daemon logged so far. */
  lines(): string[];
  /** Resolves when a line with this event, and with these fields, was logged. */
  logged(event: string, fields?: Record<string, unknown>): Promise<Record<string, unknown>>;
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** The real daemon as a process of its own, started as Xinu Host does it: one end of a socket pair is descriptor 3. */
export async function startDaemon(
  t: TestContext,
  o: {
    data: string;
    helper?: Omit<FakeHelperOptions, 'stream'>;
    main?: string;
    args?: string[];
    env?: NodeJS.ProcessEnv;
    /** Without it, a free one. */
    port?: number;
    /** Options for the runtime. */
    runtime?: string[];
  },
): Promise<DaemonProcess> {
  const port = o.port ?? (await freePort());
  const runtime = ['--import', VENDOR_HERE, ...(o.runtime ?? [])];
  const args = [...runtime, o.main ?? MAIN, '--data', o.data, '--port', String(port), ...(o.args ?? [])];
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    env: { HOME: '/var/empty', TMPDIR: process.env['TMPDIR'], ...o.env },
  });
  killOnEnd(t, child);
  const helper = new FakeHelper({ fixtures: {}, ...o.helper, stream: child.stdio[3] as Duplex });
  let text = '';
  const waiting = new Set<() => void>();
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    text += chunk;
    for (const look of [...waiting]) look();
  });
  const lines = (): string[] => text.split('\n').filter((l) => l !== '');
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('close', (code, signal) => resolve({ code, signal })),
  );
  return {
    ...{ child, port, helper, lines, ended },
    logged(event, fields = {}) {
      return new Promise((resolve, reject) => {
        const look = (): void => {
          const found = lines()
            .filter((l) => l.startsWith('{') && l.endsWith('}'))
            .map((l) => JSON.parse(l) as Record<string, unknown>)
            .find((l) => Object.entries({ event, ...fields }).every(([k, v]) => l[k] === v));
          if (found === undefined) return;
          waiting.delete(look);
          resolve(found);
        };
        waiting.add(look);
        look();
        void ended.then(() => reject(new Error(`the daemon ended without ${event}: ${text}`)));
      });
    },
  };
}
