import { systemsModule } from '../../src/systems/module.ts';
import { asMain } from '../support/as-main.ts';
import { plainRunner } from '../support/plain-runner.ts';

// The daemon in a process that a test can kill, on a machine that has no sandbox of ours: the steps run as they are.

await asMain({
  entries: (all, root) =>
    all.map((e) =>
      e.module.name === 'systems'
        ? { ...e, module: systemsModule({ dir: { root }, sandbox: plainRunner }) }
        : e,
    ),
});
