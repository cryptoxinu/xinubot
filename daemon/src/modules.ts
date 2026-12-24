import { engineModule } from './engine/module.ts';
import type { ModuleEntry } from './host.ts';
import { modelsModule } from './models/module.ts';
import { fileSecretsModule } from './models/secrets.ts';
import { policyModule } from './policy/module.ts';
import type { Redactor } from './ports.ts';
import { agentLoopModule } from './runtime/module.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';
import { coreToolsModule } from './tools/core-tools.ts';
import { coreShellModule } from './tools/shell/module.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: { dir: DataDir; redactor: Redactor; keys?: string }): ModuleEntry[] => [
  { module: storeModule(o) },
  { module: fileSecretsModule(o.keys) }, // L08: the helper takes its place
  { module: modelsModule() },
  { module: agentLoopModule() },
  { module: coreToolsModule({ folder: o.dir.root }) },
  { module: coreShellModule({ folder: o.dir.root }) },
  // Both work while paused too: decisions are taken, what expires, expires, and the system jobs run.
  { module: policyModule({ dir: o.dir }), whenPaused: true },
  { module: engineModule({ folder: o.dir.root }), whenPaused: true },
];
