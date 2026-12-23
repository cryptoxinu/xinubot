import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { BUILD_KIND, versionLine } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError, errorFields } from './errors.ts';
import { start } from './host.ts';
import { createLogger } from './log.ts';
import { modules } from './modules.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { dataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';

/** A development build never touches the real data by itself: it must be told where its own is. */
function dataFolder(given: string | undefined): string {
  if (BUILD_KIND === 'release') {
    if (given !== undefined) throw new XinuError('invalid_argument', 'a release build has one data folder');
    return join(homedir(), 'Library', 'Application Support', 'XinuBot');
  }
  if (given === undefined)
    throw new XinuError('invalid_argument', 'a development build needs --data <folder>');
  return given;
}

async function run(data: string | undefined): Promise<void> {
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
  const dir = dataDir(dataFolder(data));
  const daemon = await start({
    clock: systemClock,
    log,
    entries: modules({ dir, redactor }),
    steps: {
      guard: () => void openDataDir(dir.root),
      helper: () => undefined, // L08: the channel to Xinu Host
      restore: () => {
        const lock = takeWriterLock(dir); // L34 puts the files of a restore in place after it
        return () => lock.release();
      },
      store: () => openStore({ dir, clock: systemClock, redactor, log }),
      serve: () => undefined, // L02: the gateway
    },
  });
  // Until the gateway listens, nothing else keeps the process alive.
  const alive = systemClock.setTimer(Number.MAX_SAFE_INTEGER, () => undefined);
  const stop = (): void => {
    alive.cancel();
    daemon.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

const { values } = parseArgs({ options: { version: { type: 'boolean' }, data: { type: 'string' } } });
if (values.version === true) {
  console.log(versionLine('xinud'));
} else {
  try {
    await run(values.data);
  } catch (e) {
    const { error, message } = errorFields(e);
    console.error(`xinud: ${message ?? error}`);
    process.exitCode = 1;
  }
}
