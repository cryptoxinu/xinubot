import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BUILD_KIND, versionLine } from './build-info.ts';
import { XinuError, errorFields } from './errors.ts';
import { type Address, EXIT_BUSY, PORT } from './gateway/loopback.ts';
import { runProgram } from './program.ts';
import { dataDir } from './store/datadir.ts';
import { ownersTrash } from './tools/files/trash.ts';
import { runTry } from './try/program.ts';
import { checkPlacement } from './update/placement.ts';

/**
 * Xinu Host says where the data lies. Without that a release takes the usual place, and a development build never
 * touches the real data by itself: it must be told where its own is.
 */
function dataFolder(given: string | undefined): string {
  if (BUILD_KIND === 'release') {
    if (given !== undefined && !isAbsolute(given))
      throw new XinuError('invalid_argument', 'the data folder needs its whole path');
    if (given !== undefined) return given;
    const { homedir, username } = userInfo();
    // Where the data has a volume of its own, it opens here. While it is closed the folder is root's and is refused. Root's
    // folder alone counts, as in Xinu Host (DataVolume.swift): without its place the data is missing, and not new.
    const own = join('/Library/Application Support/XinuHome', username, 'data');
    return existsSync(dirname(own)) ? own : join(homedir, 'Library', 'Application Support', 'XinuBot');
  }
  if (given === undefined)
    throw new XinuError('invalid_argument', 'a development build needs --data <folder>');
  return given;
}

/** Another program holds something, so nothing is wrong with this one and a later start can succeed. */
const BUSY = ['port_taken', 'writer_taken'];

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
    // Xinu Host sets it when the daemon has fallen five times.
    rescue: { type: 'boolean' },
    // The daemon itself starts its second one with these, for a try-out (L95).
    door: { type: 'string' },
    key: { type: 'string' },
    as: { type: 'string' },
    try: { type: 'boolean' },
    placement: { type: 'string' },
  },
});
if (values.version === true) {
  console.log(versionLine('xinud'));
} else if (values.placement !== undefined) {
  try {
    process.exitCode = await checkPlacement(dataFolder(values.data), values.placement);
  } catch {
    process.exitCode = 1;
  }
} else if (values.try === true) {
  // Nobody reads what it says, and what it could say is of the copy.
  await runTry(values).catch(() => process.exit(1));
} else {
  try {
    const { rescue = false } = values;
    await runProgram({
      ...{ dir: dataDir(dataFolder(values.data)), address: addressOf(values) },
      ...{ rescue, toTrash: ownersTrash() },
    });
  } catch (e) {
    const { error, message } = errorFields(e);
    console.error(`xinud: ${message ?? error}`);
    const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
    process.exit(BUSY.some((r) => r === reason) ? EXIT_BUSY : 1);
  }
}
