import { BUILD_KIND } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError } from './errors.ts';
import { type Address, checkPort } from './gateway/loopback.ts';
import { type HelperLink, connectHelper } from './helper/host-ports.ts';
import { inheritedTransport } from './helper/transport.ts';
import { type ModuleEntry, type Running, start } from './host.ts';
import { createLogger } from './log.ts';
import { modules } from './modules.ts';
import type { Clock } from './ports.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { placeRestore } from './restore/place.ts';
import { checkRuntime } from './runtime-check.ts';
import { type DataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';
import type { ToTrash } from './tools/files/trash.ts';
import { emptyTemp, useOwnTemp } from './store/temp.ts';

export interface ProgramOptions {
  dir: DataDir;
  /** Null: no port at all, only the sockets in the data folder (R-351). */
  address: Address | null;
  toTrash: ToTrash;
  /** Only the program of the evals gives these two: a clock that it can move, and parts beside those that ship. */
  clock?: Clock;
  entries?: (shipped: ModuleEntry[]) => ModuleEntry[];
}

/**
 * The daemon as a program: its log on stderr, the channel to Xinu Host on descriptor 3, and an end when it is told or when
 * Xinu Host is gone.
 */
export async function runProgram(o: ProgramOptions): Promise<void> {
  const { clock = systemClock, address, dir, toTrash, entries = (shipped) => shipped } = o;
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock, redactor });
  // Node would print the message, which can hold content.
  process.on('uncaughtException', (e) => {
    log.error('crashed', e);
    process.exit(1);
  });
  const transport = inheritedTransport();
  let link: HelperLink | null = null;
  const opened = (): HelperLink => {
    if (link === null) throw new XinuError('conflict', 'the channel to Xinu Host is not open yet');
    return link;
  };
  let daemon: Running | null = null;
  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    if (daemon === null) process.exit(code);
    stopping = true;
    daemon.stop().then(
      () => process.exit(code),
      () => process.exit(1),
    );
  };
  // No daemon goes on without a helper that could check it.
  transport.onClose(() => stop(1));
  process.once('SIGTERM', () => stop(0));
  process.once('SIGINT', () => stop(0));
  daemon = await start({
    clock,
    log,
    entries: entries(
      modules({
        dir,
        redactor,
        address,
        toTrash,
        link: opened,
        shutdown: () => stop(0),
        parts: () => daemon?.health() ?? [],
      }),
    ),
    steps: {
      guard: async () => {
        if (BUILD_KIND === 'release') checkRuntime(process);
        if (address !== null) await checkPort(address.port);
        openDataDir(dir.root);
        useOwnTemp(dir);
      },
      helper: async () => {
        link = await connectHelper({ transport, clock, log });
        return () => {
          stopping = true; // The end of the channel is ours, so the program lives to say why the start failed.
          link?.client.close();
        };
      },
      restore: async () => {
        const lock = takeWriterLock(dir);
        try {
          await emptyTemp(dir, { log });
          await placeRestore(opened().client, dir.root, { log });
        } catch (e) {
          lock.release();
          throw e;
        }
        return () => lock.release();
      },
      store: () => openStore({ dir, clock, redactor, log }),
      serve: (host) => host.port('gateway').listen(),
    },
  });
}
