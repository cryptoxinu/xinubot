import { WorkerLink } from './backup/worker-link.ts';
import { BUILD_KIND } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError } from './errors.ts';
import { type Address, checkPort } from './gateway/loopback.ts';
import { type HelperLink, connectHelper } from './helper/host-ports.ts';
import { inheritedTransport } from './helper/transport.ts';
import { type Running, start } from './host.ts';
import { type Logger, createLogger } from './log.ts';
import { modules } from './modules.ts';
import { placeRestore } from './restore/place.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { checkRuntime } from './runtime-check.ts';
import { dataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';
import { UpdateFiles } from './update/journal.ts';
import type { ProvenanceCheck } from './update/provenance.ts';
import type { WebOptions } from './web/module.ts';
import { type Waits, listenerCopy, turnBack, waitsFor } from './update/listener.ts';

/** What a test puts in the place of the outside world. */
export interface Outside {
  web?: Pick<WebOptions, 'net' | 'ca'>;
  proves?: ProvenanceCheck;
}

/** The daemon as Xinu Host starts it, until it ends the process. */
export async function run(folder: string, address: Address, outside: Outside = {}): Promise<void> {
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
  // Node would print the message, which can hold content.
  process.on('uncaughtException', (e) => {
    log.error('crashed', e);
    process.exit(1);
  });
  const own = dataDir(folder);
  // A newer build that did not come up has changed the database: then this one works on a copy from before it (L86).
  const waits = waitsFor(own.root);
  const dir = waits === null ? own : dataDir(new UpdateFiles(own.root).listener);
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
    clock: systemClock,
    log,
    entries: modules({
      dir,
      redactor,
      address,
      link: opened,
      shutdown: () => stop(0),
      parts: () => daemon?.health() ?? [],
      ...(waits === null ? {} : { waits }),
      ...outside,
    }),
    steps: {
      guard: async () => {
        if (BUILD_KIND === 'release') checkRuntime(process);
        await checkPort(address.port);
        openDataDir(own.root);
      },
      helper: async () => {
        link = await connectHelper({ transport, clock: systemClock, log });
        return () => {
          stopping = true; // The end of the channel is ours, so the program lives to say why the start failed.
          link?.client.close();
        };
      },
      restore: async () => {
        const lock = takeWriterLock(own);
        try {
          if (waits === null) {
            await turnBack(own.root, opened().health.appVersion);
            await placeRestore(opened().client, own.root, { log });
          } else await openListener(waits, log);
        } catch (e) {
          lock.release();
          throw e;
        }
        return () => lock.release();
      },
      store: () => openStore({ dir, clock: systemClock, redactor, log }),
      serve: (host) => host.port('gateway').listen(),
    },
  });
}

async function openListener(waits: Waits, log: Logger): Promise<void> {
  const worker = new WorkerLink();
  try {
    openDataDir((await listenerCopy(waits, worker)).root);
    log.info('update.waits', { version: waits.journal.to });
  } finally {
    await worker.end();
  }
}
