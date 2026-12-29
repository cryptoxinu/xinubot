import { documentsModule } from '../../src/documents/module.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { asMain } from '../support/as-main.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { onPlain } from '../support/plain-runner.ts';

// The daemon in a process that a test can kill, on a machine that has no sandbox: a plain child reads the sheet.

await asMain({
  entries: (all, folder) =>
    all.map((e) => ({
      ...e,
      module:
        e.module.name === 'documents'
          ? onPlain((sandbox) => documentsModule({ folder, sandbox }), new PlainRunner())
          : onOneDisk(e.module, folder),
    })),
});
