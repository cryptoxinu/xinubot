import { documentsModule } from '../../src/documents/module.ts';
import { sheetLinksModule } from '../../src/sheet-links/module.ts';
import { PlainRunner } from '../documents/support/runner.ts';
import { asMain } from '../support/as-main.ts';

// The same as `child.ts` for a sheet online, which is asked every two seconds whether it is another one.

await asMain({
  entries: (all, folder) =>
    all.map((e) => {
      if (e.module.name === 'documents')
        return { ...e, module: documentsModule({ folder, sandbox: new PlainRunner() }) };
      return e.module.name === 'sheet-links' ? { ...e, module: sheetLinksModule({ everyMs: 2_000 }) } : e;
    }),
});
