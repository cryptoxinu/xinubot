import { parseArgs } from 'node:util';
import { systemClock } from '../../src/clock.ts';
import { XinuError } from '../../src/errors.ts';
import { type HelperLink, connectHelper, helperModule } from '../../src/helper/host-ports.ts';
import { inheritedTransport } from '../../src/helper/transport.ts';
import { type DaemonModule, start } from '../../src/host.ts';
import { createLogger } from '../../src/log.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import { dataDir, openDataDir } from '../../src/store/datadir.ts';
import { openStore } from '../../src/store/index.ts';

/**
 * The daemon with one more part, which gets the key of a provider as every part does, uses it in a request that is
 * refused, and logs that and a diagnostic report. The parent looks for the key in all of it.
 */
const { values } = parseArgs({
  options: { data: { type: 'string', default: '' }, port: { type: 'string' } },
});
const redactor = new PatternRedactor();
const log = createLogger({ write: (line) => process.stderr.write(line), clock: systemClock, redactor });
const dir = dataDir(values.data);
let link: HelperLink;

const probe: DaemonModule = {
  ...{ name: 'probe', core: false, requires: [] },
  wire: () => undefined,
  async work(h) {
    const key = await h.port('secretSource').get('provider.example');
    try {
      const { status } = await fetch(`http://127.0.0.1:${process.env['TEST_PORT'] ?? ''}/`, {
        headers: { authorization: `Bearer ${key}` },
      });
      // A provider can repeat the key that it refuses.
      throw new XinuError('tool_failed', `${status}: the key ${key} is refused`);
    } catch (e) {
      h.log.error('probe.failed', e, { authorization: `Bearer ${key}` });
      h.log.error('probe.crashed', new Error(`with ${key}`));
    }
    process.stderr.write(`${JSON.stringify(process.report.getReport())}\n`);
    h.log.info('probe.done');
  },
};

await start({
  ...{ clock: systemClock, log },
  entries: [
    { module: helperModule({ link: () => link, shutdown: () => undefined, parts: () => [] }) },
    { module: probe },
  ],
  steps: {
    guard: () => void openDataDir(dir.root),
    helper: async () => {
      link = await connectHelper({ transport: inheritedTransport(), clock: systemClock, log });
    },
    restore: () => undefined,
    store: () => openStore({ dir, clock: systemClock, redactor, log }),
    serve: () => undefined,
  },
});
