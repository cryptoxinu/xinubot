import { appendFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { BUILD_KIND } from '../build-info.ts';
import { systemClock } from '../clock.ts';
import { XinuError } from '../errors.ts';
import { type Running, start } from '../host.ts';
import { createLogger } from '../log.ts';
import { withoutHost } from '../policy/host-view.ts';
import { PatternRedactor } from '../redact/pattern-redactor.ts';
import { checkRuntime } from '../runtime-check.ts';
import { dataDir, openDataDir } from '../store/datadir.ts';
import { openStore } from '../store/index.ts';
import { takeWriterLock } from '../store/lock.ts';
import { emptyTemp, useOwnTemp } from '../store/temp.ts';
import { speaksAs } from './copy.ts';
import { tryModules } from './modules.ts';
import { noHost } from './no-host.ts';

const MOST_LOG = 8 * 1024 * 1024;

export interface TryArgs {
  data?: string | undefined;
  door?: string | undefined;
  /** The public half of the key by which the real daemon speaks to it, made for this one start. */
  key?: string | undefined;
  /** The version that it is, as no Xinu Host says it. */
  as?: string | undefined;
}

/** What the try-out says of itself lies in the copy and goes with it: nothing of it is to be in the real log. */
function writesTo(path: string): (line: string) => void {
  let left = MOST_LOG;
  return (line) => {
    left -= Buffer.byteLength(line);
    if (left < 0) return;
    try {
      appendFileSync(path, line, { mode: 0o600 });
    } catch {
      // The folder is not there before step `guard`, and a try-out does not end for its log.
    }
  };
}

/** The daemon of a try-out: this program on a copy of the data, with no Xinu Host behind it (R-569). */
export async function runTry(o: TryArgs): Promise<void> {
  const { data = '', door = '', key = '', as: version = '' } = o;
  if (!isAbsolute(data) || !isAbsolute(door) || key === '' || version === '')
    throw new XinuError('invalid_argument', 'only Xinu Bot starts a try-out');
  const dir = dataDir(data);
  const clock = systemClock;
  const redactor = new PatternRedactor();
  const log = createLogger({ write: writesTo(join(data, 'logs', 'try.log')), clock, redactor });
  process.on('uncaughtException', () => process.exit(1));
  const link = noHost({ version, now: clock.now() });
  let daemon: Running | null = null;
  const shutdown = (): void => process.exit(0);
  daemon = await start({
    ...{ clock, log },
    entries: tryModules({
      ...{ dir, redactor, door, shutdown, link: () => link },
      parts: () => daemon?.health() ?? [],
    }),
    steps: {
      guard: () => {
        // Its arguments are ours: `child.ts` writes them, and Xinu Host starts no try-out.
        if (BUILD_KIND === 'release')
          checkRuntime({ env: process.env, execArgv: process.execArgv, argv: [] });
        openDataDir(dir.root, { isCopy: true });
        useOwnTemp(dir);
      },
      helper: () => undefined,
      restore: async () => {
        const lock = takeWriterLock(dir);
        await emptyTemp(dir, { log });
        return () => lock.release();
      },
      // Nobody can tell it which rule is the newest. What a rule could open is not here, and behind the door the real one
      // goes by its own. The key is written in here, in the walls: outside of them nobody opens what a try-out has written.
      store: () => {
        speaksAs(dir.database, key);
        return withoutHost(openStore({ dir, clock, redactor, log }));
      },
      serve: (host) => host.port('gateway').listen(),
    },
  });
}
