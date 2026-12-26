import { parseArgs } from 'node:util';
import { registerConnectGuard } from '../../src/connections/registry.ts';
import { systemClock } from '../../src/clock.ts';
import { type HelperLink, connectHelper } from '../../src/helper/host-ports.ts';
import { inheritedTransport } from '../../src/helper/transport.ts';
import { type Running, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';
import { takeWriterLock } from '../../src/store/lock.ts';
import { registerFakes } from './fake-connectors.ts';
import { fakeModule } from './fake-start.ts';
import { FakeNetwork } from './fake-network.ts';
import { shipped } from './shipped.ts';

// The daemon as `main.ts` starts it, in a process that a test can kill, with the made-up services of the test on an
// internet that the test plays. `XINU_WEB` says where that one is. With `real` the modules that ship are all there and no
// service is made up: the test plays Google and Microsoft themselves.

const { values } = parseArgs({ options: { data: { type: 'string' }, port: { type: 'string' } } });
const { data = '', port = '0' } = values;
const {
  names,
  places,
  ca,
  real = false,
} = JSON.parse(process.env['XINU_WEB'] ?? '{}') as {
  names: [string, string[]][];
  places: [string, number][];
  ca: string;
  real?: boolean;
};
const net = new FakeNetwork();
for (const [name, at] of names) net.names.set(name, at);
for (const [at, own] of places) net.places.set(at, own);

const redactor = new PatternRedactor();
const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
const dir = dataDir(data);
const none = (): Promise<void> => Promise.resolve();
let link!: HelperLink;
let daemon: Running | null = null;
const stop = (): void => void daemon?.stop().then(() => process.exit(0));
process.once('SIGTERM', stop);

daemon = await start({
  ...{ clock: systemClock, log },
  entries: [
    // The made-up services bring both suites, and a mail of their own.
    ...shipped({ dir, redactor, address: { port: Number(port) }, web: { net, ca } }, () => link).filter(
      (e) => real || !['cloud-files', 'mail', 'calendar-contacts'].includes(e.module.name),
    ),
    {
      module: fakeModule('fake-connectors', {
        core: true,
        wire(h) {
          if (!real)
            registerFakes((q) => h.port('connections').ask(q), {
              told: [],
              waits: { stop: none, catchUp: none, proof: none },
            });
          registerConnectGuard('test', () => null);
        },
      }),
    },
  ],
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
