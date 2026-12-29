import { parseArgs } from 'node:util';
import { systemClock } from '../../src/clock.ts';
import { type HelperLink, connectHelper } from '../../src/helper/host-ports.ts';
import { inheritedTransport } from '../../src/helper/transport.ts';
import { type Running, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { shipped } from './shipped.ts';

type Entries = ReturnType<typeof shipped>;

/**
 * The daemon as `main.ts` starts it, in a process that a test can kill: with the parts that ship, and with what the test
 * makes of them.
 */
export async function asMain(p: {
  web?: Parameters<typeof shipped>[0]['web'];
  /** The services that the build knows, in the place of its own list. */
  directory?: unknown;
  /** A phone line that is not real. */
  phone?: Parameters<typeof shipped>[0]['phone'];
  entries: (all: Entries, root: string) => Entries;
}): Promise<void> {
  const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string' } } });
  const { data = '', port = '0' } = values;
  const redactor = new PatternRedactor();
  const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
  const dir = dataDir(data);
  let link!: HelperLink;
  let daemon: Running | null = null;
  const stop = (): void => void daemon?.stop().then(() => process.exit(0));
  process.once('SIGTERM', stop);

  const parts = {
    dir,
    redactor,
    address: { port: Number(port) },
    ...(p.web === undefined ? {} : { web: p.web }),
    ...(p.directory === undefined ? {} : { connections: { directory: p.directory } }),
    ...(p.phone === undefined ? {} : { phone: p.phone }),
  };
  daemon = await start({
    ...{ clock: systemClock, log },
    entries: p.entries(
      shipped(parts, () => link),
      dir.root,
    ),
    steps: {
      guard: () => void openDataDir(dir.root),
      helper: async () => {
        const transport = inheritedTransport();
        transport.onClose(stop);
        link = await connectHelper({ transport, clock: systemClock, log });
        return () => link.client.close();
      },
      restore: () => {
        const lock = takeWriterLock(dir);
        return () => lock.release();
      },
      store: () => openStore({ dir, clock: systemClock, redactor, log }),
      serve: (h) => h.port('gateway').listen(),
    },
  });
}
