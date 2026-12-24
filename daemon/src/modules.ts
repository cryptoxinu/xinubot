import { botsModule } from './bots/module.ts';
import { BUILD_KIND } from './build-info.ts';
import { development } from './dev/index.ts';
import { type Address, loopback } from './gateway/loopback.ts';
import { gatewayModule } from './gateway/module.ts';
import { engineModule } from './engine/module.ts';
import type { ModuleEntry } from './host.ts';
import { modelsModule } from './models/module.ts';
import { fileSecretsModule } from './models/secrets.ts';
import { policyModule } from './policy/module.ts';
import type { Redactor } from './ports.ts';
import { agentLoopModule } from './runtime/module.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: {
  dir: DataDir;
  redactor: Redactor;
  address: Address;
  keys?: string;
}): ModuleEntry[] => [
  { module: storeModule(o) },
  { module: fileSecretsModule(o.keys) }, // L08: the helper takes its place
  { module: modelsModule() },
  ...(development === null ? [] : [{ module: development.standIns(o) }]),
  { module: agentLoopModule() },
  { module: botsModule({ dir: o.dir }), whenPaused: true },
  // Both work while paused too: decisions are taken, what expires, expires, and the system jobs run.
  { module: policyModule({ dir: o.dir }), whenPaused: true },
  { module: engineModule({ folder: o.dir.root }), whenPaused: true },
  { module: gatewayModule({ listener: loopback(o.address), release: BUILD_KIND === 'release' }) },
];
