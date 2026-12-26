import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';

// Work that nobody waits for does not begin while the Mac is busy, and it is looked at once a minute. The machine that runs
// these tests is always busy, so a test of what such work does would mostly wait for that.
os.loadavg = () => [0, 0, 0];
syncBuiltinESMExports();

/** The same for a daemon that is started as a process of its own. */
export const CALM = { NODE_OPTIONS: `--import=${import.meta.url}` };
