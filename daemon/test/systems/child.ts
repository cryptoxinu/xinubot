import { systemsModule } from '../../src/systems/module.ts';
import { asMain } from '../support/as-main.ts';
import { onPlain } from '../support/plain-runner.ts';

// The daemon in a process that a test can kill, on a machine that has no sandbox of ours: the steps run as they are.

await asMain({
  entries: (all, root) =>
    all.map((e) =>
      e.module.name === 'systems'
        ? { ...e, module: onPlain((sandbox) => systemsModule({ dir: { root }, sandbox })) }
        : e,
    ),
});
