import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { TestContext } from 'node:test';
import { RUNTIME_OPTIONS } from '../../src/runtime-check.ts';
import { FakeHelper, type FakeHelperOptions } from './fake-helper.ts';
import { killOnEnd } from './on-end.ts';
import { freePort } from './program.ts';

const MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');
const VENDOR_HERE = new URL('./vendor-here.ts', import.meta.url).href;
const NO_LOCK = new URL('./no-lock.ts', import.meta.url).href;

export interface DaemonProcess {
  child: ChildProcess;
  /** 0 for one that opens none. */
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
    /** Without it, a free one. Null: none is opened, and its sockets are the way in. */
    port?: number | null;
    helper?: Omit<FakeHelperOptions, 'stream'>;
    main?: string;
    /** The runtime that runs it. Without it, the one of this test. */
    program?: string;
    args?: string[];
    env?: NodeJS.ProcessEnv;
    /** Options for the runtime. */
    runtime?: string[];
    /** `main` is a release: it is given what Xinu Host gives and nothing else, as it refuses the rest. */
    release?: boolean;
  },
): Promise<DaemonProcess> {
  const port = o.port === undefined ? await freePort() : o.port;
  const runtime =
    o.release === true
      ? RUNTIME_OPTIONS
      : ['--import', VENDOR_HERE, '--import', NO_LOCK, ...(o.runtime ?? [])];
  const address = port === null ? [] : ['--port', String(port)];
  const args = [...runtime, o.main ?? MAIN, ...address, '--data', o.data, ...(o.args ?? [])];
  const child = spawn(o.program ?? process.execPath, args, {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    env: {
      ...{ HOME: '/var/empty', TMPDIR: process.env['TMPDIR'] },
      // Without what Node has compiled already, each daemon compiles all of its code again. A release takes nothing of ours.
      ...(o.release === true
        ? { LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
        : { NODE_COMPILE_CACHE: process.env['NODE_COMPILE_CACHE'] }),
      ...o.env,
    },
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
    ...{ child, port: port ?? 0, helper, lines, ended },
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
