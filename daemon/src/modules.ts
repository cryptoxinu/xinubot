import { BUILD_KIND } from './build-info.ts';
import { development } from './dev/index.ts';
import { type Address, loopback } from './gateway/loopback.ts';
import { gatewayModule } from './gateway/module.ts';
import { engineModule } from './engine/module.ts';
import { standIns } from './engine/stand-ins.ts';
import type { ModuleEntry } from './host.ts';
import type { Redactor } from './ports.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: { dir: DataDir; redactor: Redactor; address: Address }): ModuleEntry[] => [
  { module: storeModule(o) },
  ...(development === null ? [] : [{ module: development.standIns(o) }]),
  { module: standIns }, // until L05 and L06 bring the real ones
  // It works while paused too: what expires, expires, and the system jobs run.
  { module: engineModule({ folder: o.dir.root }), whenPaused: true },
  { module: gatewayModule({ listener: loopback(o.address), release: BUILD_KIND === 'release' }) },
];
