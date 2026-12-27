import { registerConnectGuard } from '../../src/connections/registry.ts';
import { asMain } from './as-main.ts';
import { registerFakes } from './fake-connectors.ts';
import { fakeModule } from './fake-start.ts';
import { FakeNetwork } from './fake-network.ts';

// The daemon with the made-up services of the test on an internet that the test plays. `XINU_WEB` says where that one is.
// With `real` the modules that ship are all there and no service is made up: the test plays Google and Microsoft themselves.

const {
  names,
  places,
  ca,
  real = false,
  directory,
} = JSON.parse(process.env['XINU_WEB'] ?? '{}') as {
  names: [string, string[]][];
  places: [string, number][];
  ca: string;
  real?: boolean;
  /** The services of the list, in the place of those that ship. */
  directory?: unknown;
};
const net = new FakeNetwork();
for (const [name, at] of names) net.names.set(name, at);
for (const [at, own] of places) net.places.set(at, own);
const none = (): Promise<void> => Promise.resolve();

await asMain({
  web: { net, ca },
  ...(directory === undefined ? {} : { directory }),
  entries: (all) => [
    // The made-up services bring both suites, and a mail of their own.
    ...all.filter(
      (e) => real || !['cloud-files', 'mail', 'calendar-contacts', 'slack'].includes(e.module.name),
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
});
