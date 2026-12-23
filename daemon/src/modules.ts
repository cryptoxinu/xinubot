import { type HelperLink, helperModule } from './helper/host-ports.ts';
import type { ModuleEntry } from './host.ts';
import type { Redactor } from './ports.ts';
import type { DataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';
import type { Health } from './works.ts';

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: {
  dir: DataDir;
  redactor: Redactor;
  link: () => HelperLink;
  shutdown: () => void;
  parts: () => Health[];
}): ModuleEntry[] => [{ module: storeModule(o) }, { module: helperModule(o), whenPaused: true }];
