import { engineModule } from './engine/module.ts';
import { standIns } from './engine/stand-ins.ts';
import type { ModuleEntry } from './host.ts';
import { modelsModule } from './models/module.ts';
import { fileSecretsModule } from './models/secrets.ts';
import type { Redactor } from './ports.ts';
import { agentLoopModule } from './runtime/module.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';
import { blockAll } from './tools/block-all.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: { dir: DataDir; redactor: Redactor; keys?: string }): ModuleEntry[] => [
  { module: storeModule(o) },
  { module: fileSecretsModule(o.keys) }, // L08: the helper takes its place
  { module: modelsModule() },
  { module: standIns }, // until L06 brings the real ones
  { module: blockAll }, // the same
  { module: agentLoopModule() },
  // It works while paused too: what expires, expires, and the system jobs run.
  { module: engineModule({ folder: o.dir.root }), whenPaused: true },
];
