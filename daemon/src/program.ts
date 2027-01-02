import { join } from 'node:path';
import { WorkerLink } from './backup/worker-link.ts';
import { BUILD_KIND } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError } from './errors.ts';
import { type Address, checkPort } from './gateway/loopback.ts';
import { type HelperLink, connectHelper } from './helper/host-ports.ts';
import { inheritedTransport } from './helper/transport.ts';
import { type Host, type ModuleEntry, type Running, start } from './host.ts';
import { type Logger, createLogger } from './log.ts';
import { modules, rescueModules } from './modules.ts';
import { partsOf } from './parts.ts';
import type { Clock } from './ports.ts';
import { placeRestore } from './restore/place.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { checkRuntime } from './runtime-check.ts';
import { type DataDir, dataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';
import type { ToTrash } from './tools/files/trash.ts';
import { emptyTemp, useOwnTemp } from './store/temp.ts';
import { UpdateFiles } from './update/journal.ts';
import type { ProvenanceCheck } from './update/provenance.ts';
import { takeOperatorBack } from './update/operator-back.ts';
import { openRescue, rescueDir } from './update/rescue.ts';
import type { WebOptions } from './web/module.ts';
import { type Waits, listenerCopy, turnBack, waitsFor } from './update/listener.ts';

/** What a test puts in the place of the outside world. */
export interface Outside {
  importer?: boolean;
  web?: Pick<WebOptions, 'net' | 'ca'>;
  proves?: ProvenanceCheck;
  trialMs?: number;
}

export interface ProgramOptions {
  dir: DataDir;
  /** Null: no port at all, only the sockets in the data folder (R-351). */
  address: Address | null;
  toTrash: ToTrash;
  /** It has fallen five times, and only says so (R-542). */
  rescue?: boolean;
  /** Only the program of the evals gives these two: a clock that it can move, and parts beside those that ship. */
  clock?: Clock;
  entries?: (shipped: ModuleEntry[]) => ModuleEntry[];
  outside?: Outside;
}

/**
 * The daemon as a program: its log on stderr, the channel to Xinu Host on descriptor 3, and an end when it is told or when
 * Xinu Host is gone.
 */
export async function runProgram(o: ProgramOptions): Promise<void> {
  const { clock = systemClock, address, dir: own, toTrash, rescue = false } = o;
  const { entries = (shipped) => shipped } = o;
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock, redactor });
  // Node would print the message, which can hold content.
  process.on('uncaughtException', (e) => {
    log.error('crashed', e);
    process.exit(1);
  });
  // A newer build that did not come up has changed the database: then this one works on a copy from before it (L86).
  const waits = rescue ? null : waitsFor(own.root);
  const dir = waits === null ? own : dataDir(new UpdateFiles(own.root).listener);
  const transport = inheritedTransport();
  let link: HelperLink | null = null;
  const opened = (): HelperLink => {
    if (link === null) throw new XinuError('conflict', 'the channel to Xinu Host is not open yet');
    return link;
  };
  let daemon: Running | null = null;
  let stopping = false;
  let counted: string | null = null;
  /** An end that was asked for is no fall of the build that is still being judged. */
  const orderly = (): void => {
    try {
      if (counted !== null) new UpdateFiles(own.root).uncountStart(counted);
    } catch (e) {
      log.error('update.uncount', e);
    }
  };
  const stop = (code: number): void => {
    if (stopping) return;
    if (daemon === null) {
      if (code === 0) orderly();
      process.exit(code);
    }
    stopping = true;
    daemon.stop().then(
      () => {
        if (code === 0) orderly();
        process.exit(code);
      },
      () => process.exit(1),
    );
  };
  // No daemon goes on without a helper that could check it.
  transport.onClose(() => stop(1));
  process.once('SIGTERM', () => stop(0));
  process.once('SIGINT', () => stop(0));
  const shared = {
    ...{ redactor, address, link: opened, shutdown: () => stop(0) },
    parts: () => daemon?.health() ?? [],
  };
  const helper = async (): Promise<() => void> => {
    link = await connectHelper({ transport, clock, log });
    return () => {
      stopping = true; // The end of the channel is ours, so the program lives to say why the start failed.
      link?.client.close();
    };
  };
  const serve = (host: Host): Promise<() => Promise<void>> => host.port('gateway').listen();
  if (rescue) {
    const small = dataDir(join(new UpdateFiles(own.root).folder, 'rescue'));
    daemon = await start({
      ...{ clock, log, entries: rescueModules({ ...shared, root: own.root, dir: small }) },
      steps: {
        guard: async () => {
          if (BUILD_KIND === 'release') checkRuntime(process);
          if (address !== null) await checkPort(address.port);
          useOwnTemp(rescueDir(own.root));
        },
        ...{ helper, serve },
        // Another daemon may still have the data folder: then this one is not needed.
        restore() {
          const lock = takeWriterLock(own);
          return () => lock.release();
        },
        store: () => openRescue(own.root, small, () => openStore({ dir: small, clock, redactor, log }), log),
      },
    });
    log.info('update.rescue');
    return;
  }
  daemon = await start({
    clock,
    log,
    entries: entries(
      modules({ ...shared, dir, toTrash, ...(waits === null ? {} : { waits }), ...o.outside }),
    ),
    // One that waits for the owner's word is without most of them on purpose.
    ...(waits === null ? { expects: partsOf(o.outside ?? {}) } : {}),
    steps: {
      guard: async () => {
        if (BUILD_KIND === 'release') checkRuntime(process);
        if (address !== null) await checkPort(address.port);
        openDataDir(own.root);
        useOwnTemp(own);
      },
      helper: async () => {
        const undo = await helper();
        const version = opened().health.appVersion;
        if (new UpdateFiles(own.root).countStart(version)) counted = version;
        return undo;
      },
      restore: async () => {
        const lock = takeWriterLock(own);
        try {
          await emptyTemp(own, { log });
          if (waits === null) {
            const version = opened().health.appVersion;
            await takeOperatorBack(opened().client, own.root, { version, now: clock.now() });
            await turnBack(own.root, version);
            await placeRestore(opened().client, own.root, { log, version });
          } else await openListener(waits, log);
        } catch (e) {
          lock.release();
          throw e;
        }
        return () => lock.release();
      },
      store: () => openStore({ dir, clock, redactor, log }),
      serve,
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
