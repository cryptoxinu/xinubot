import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BUILD_KIND, versionLine } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError, errorFields } from './errors.ts';
import { type HelperLink, connectHelper } from './helper/host-ports.ts';
import { inheritedTransport } from './helper/transport.ts';
import { type Running, start } from './host.ts';
import { createLogger } from './log.ts';
import { modules } from './modules.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { checkRuntime } from './runtime-check.ts';
import { dataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';

/**
 * Xinu Host says where the data lies. Without that a release takes the usual place, and a development build never
 * touches the real data by itself: it must be told where its own is.
 */
function dataFolder(given: string | undefined): string {
  if (BUILD_KIND === 'release') {
    if (given !== undefined && !isAbsolute(given))
      throw new XinuError('invalid_argument', 'the data folder needs its whole path');
    if (given !== undefined) return given;
    return join(homedir(), 'Library', 'Application Support', 'XinuBot');
  }
  if (given === undefined)
    throw new XinuError('invalid_argument', 'a development build needs --data <folder>');
  return given;
}

/** What Xinu Host reads from the way the daemon ended. */
const EXIT = { failed: 1, busy: 75 } as const;
/** Another program holds something, so nothing is wrong with this one and a later start can succeed. */
const BUSY = ['port_taken', 'writer_taken'];

async function run(data: string | undefined): Promise<void> {
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
  // Node would print the message, which can hold content.
  process.on('uncaughtException', (e) => {
    log.error('crashed', e);
    process.exit(1);
  });
  const dir = dataDir(dataFolder(data));
  const transport = inheritedTransport();
  let link: HelperLink | null = null;
  let daemon: Running | null = null;
  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    if (daemon === null) process.exit(code);
    stopping = true;
    daemon.stop().then(
      () => process.exit(code),
      () => process.exit(EXIT.failed),
    );
  };
  // No daemon goes on without a helper that could check it.
  transport.onClose(() => stop(EXIT.failed));
  process.once('SIGTERM', () => stop(0));
  process.once('SIGINT', () => stop(0));
  daemon = await start({
    clock: systemClock,
    log,
    entries: modules({
      dir,
      redactor,
      link: () => {
        if (link === null) throw new XinuError('conflict', 'the channel to Xinu Host is not open yet');
        return link;
      },
      shutdown: () => stop(0),
      parts: () => daemon?.health() ?? [],
    }),
    steps: {
      guard: () => {
        if (BUILD_KIND === 'release') checkRuntime(process);
        openDataDir(dir.root);
      },
      helper: async () => {
        link = await connectHelper({ transport, clock: systemClock, log });
        return () => {
          stopping = true; // The end of the channel is ours, so the program lives to say why the start failed.
          link?.client.close();
        };
      },
      restore: () => {
        const lock = takeWriterLock(dir); // L34 puts the files of a restore in place after it
        return () => lock.release();
      },
      store: () => openStore({ dir, clock: systemClock, redactor, log }),
      serve: () => undefined, // L02: the gateway
    },
  });
}

const { values } = parseArgs({
  options: {
    version: { type: 'boolean' },
    data: { type: 'string' },
    // Set by Xinu Host. The gateway (L02) checks and uses them.
    port: { type: 'string' },
    name: { type: 'string' },
  },
});
if (values.version === true) {
  console.log(versionLine('xinud'));
} else {
  try {
    await run(values.data);
  } catch (e) {
    const { error, message } = errorFields(e);
    console.error(`xinud: ${message ?? error}`);
    const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
    const busy = BUSY.some((r) => r === reason);
    process.exit(busy ? EXIT.busy : EXIT.failed);
  }
}
