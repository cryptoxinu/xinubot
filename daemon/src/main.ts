import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BUILD_KIND, versionLine } from './build-info.ts';
import { systemClock } from './clock.ts';
import { XinuError, errorFields } from './errors.ts';
import { type Address, EXIT_BUSY, PORT, checkPort } from './gateway/loopback.ts';
import { type HelperLink, connectHelper } from './helper/host-ports.ts';
import { inheritedTransport } from './helper/transport.ts';
import { type Running, start } from './host.ts';
import { createLogger } from './log.ts';
import { modules } from './modules.ts';
import { placeRestore } from './restore/place.ts';
import { PatternRedactor } from './redact/pattern-redactor.ts';
import { checkRuntime } from './runtime-check.ts';
import { dataDir, openDataDir } from './store/datadir.ts';
import { openStore } from './store/index.ts';
import { takeWriterLock } from './store/lock.ts';
import { emptyTemp, useOwnTemp } from './store/temp.ts';

/**
 * Xinu Host says where the data lies. Without that a release takes the usual place, and a development build never
 * touches the real data by itself: it must be told where its own is.
 */
function dataFolder(given: string | undefined): string {
  if (BUILD_KIND === 'release') {
    if (given !== undefined && !isAbsolute(given))
      throw new XinuError('invalid_argument', 'the data folder needs its whole path');
    if (given !== undefined) return given;
    return join(userInfo().homedir, 'Library', 'Application Support', 'XinuBot');
  }
  if (given === undefined)
    throw new XinuError('invalid_argument', 'a development build needs --data <folder>');
  return given;
}

/** Another program holds something, so nothing is wrong with this one and a later start can succeed. */
const BUSY = ['port_taken', 'writer_taken'];

async function run(data: string | undefined, address: Address | null): Promise<void> {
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
    }),
    steps: {
      guard: async () => {
        if (BUILD_KIND === 'release') checkRuntime(process);
        if (address !== null) await checkPort(address.port);
        openDataDir(dir.root);
        useOwnTemp(dir);
      },
      helper: async () => {
        link = await connectHelper({ transport, clock: systemClock, log });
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
      store: () => openStore({ dir, clock: systemClock, redactor, log }),
      serve: (host) => host.port('gateway').listen(),
    },
  });
}

/**
 * Set by Xinu Host from its own settings. A release that is given no port opens none: the sockets in its data folder
 * are the way in then (R-351).
 */
function addressOf(o: { port?: string | undefined; name?: string | undefined }): Address | null {
  if (BUILD_KIND === 'release' && o.port === undefined && o.name === undefined) return null;
  const port = o.port === undefined ? PORT : Number(o.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new XinuError('invalid_argument', '--port takes a number from 1 to 65535');
  if (o.name === undefined) return { port };
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(o.name))
    throw new XinuError('invalid_argument', '--name takes the name of this Mac on the private network');
  return { port, name: o.name };
}

const { values } = parseArgs({
  options: {
    version: { type: 'boolean' },
    data: { type: 'string' },
    port: { type: 'string' },
    name: { type: 'string' },
  },
});
if (values.version === true) {
  console.log(versionLine('xinud'));
} else {
  try {
    await run(values.data, addressOf(values));
  } catch (e) {
    const { error, message } = errorFields(e);
    console.error(`xinud: ${message ?? error}`);
    const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
    process.exit(BUSY.some((r) => r === reason) ? EXIT_BUSY : 1);
  }
}
