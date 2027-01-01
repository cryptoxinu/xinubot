import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The program that runs the daemon. A job gets it too, to read and to start, under the name `node`. */
export interface Runtime {
  program: string;
  /** What it reads to start. The runtime that ships needs nothing; one of a package manager has libraries beside it. */
  libraries: readonly string[];
}

/** Those that every program of the Mac has. */
const SYSTEM = /^\/(?:usr\/lib|System)\//;

export function ownRuntime(): Runtime {
  // Its types do not know the switch yet.
  const report = process.report as NodeJS.ProcessReport & { excludeNetwork: boolean };
  const before = report.excludeNetwork;
  // Otherwise it asks the network for the name of each address.
  report.excludeNetwork = true;
  try {
    const { sharedObjects = [] } = report.getReport() as { sharedObjects?: string[] };
    const own = sharedObjects.filter((path) => !SYSTEM.test(path) && path !== process.execPath);
    return { program: process.execPath, libraries: [...new Set(own.flatMap(readBy))] };
  } finally {
    report.excludeNetwork = before;
  }
}

/**
 * Where the packages of a checkout lie. A copy of one can have them behind a link, and a sandbox judges real paths only: what
 * it opens under the name of the link stays shut.
 */
export const packagesOf = (checkout: string): string => realpathSync.native(join(checkout, 'node_modules'));

/** What must be open for one library: its folder, and with Homebrew the links to it and the settings of OpenSSL. */
function readBy(library: string): string[] {
  const [, brew = '', formula = ''] = /^(.+)\/Cellar\/([^/]+)\//.exec(library) ?? [];
  return [
    dirname(library),
    ...(brew === '' ? [] : [`${brew}/opt`]),
    ...(formula.startsWith('openssl') ? [`${brew}/etc/${formula}/openssl.cnf`] : []),
  ];
}
