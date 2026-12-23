import type { ModuleEntry } from './host.ts';
import type { Redactor } from './ports.ts';
import { claudePlanModule } from './runtime/claude-plan/index.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: { dir: DataDir; redactor: Redactor }): ModuleEntry[] => [
  { module: storeModule(o) },
  // Claude on the owner's subscription (L39). Off until the Claude Agent SDK is installed with the owner's go-ahead.
  { module: claudePlanModule() },
];
