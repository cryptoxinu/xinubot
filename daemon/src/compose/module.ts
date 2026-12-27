import { validateDocumentCard } from '@xinu/proto/validators';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts, registerStoreAccess, registerSubjectRule } from '../policy/index.ts';
import { registerBotCard } from '../tools/bot-cards.ts';
import { folderSubjects } from '../tools/files/files-write.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { accessIn } from '../tools/files/place.ts';
import { registerLinks } from '../web/address-record.ts';
import { DocRows } from './rows.ts';
import { documentTool } from './tool.ts';

/** Letters, reports and contracts from blocks and sources, checked by code and kept in versions (L51a). */
export function composeModule(): DaemonModule {
  return {
    name: 'compose',
    core: false,
    requires: ['toolRegistry', 'fileParts', 'documentWork', 'homeRepo', 'proposals', 'roster'],
    wire(h) {
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const parts = (): FileParts => files ?? h.port('fileParts');
      const newId = idMaker(h.clock);
      const rows = new DocRows(
        () => h.store,
        () => h.port('blobs'),
      );
      h.extend('toolRegistry', (r) =>
        r.register(
          documentTool({
            ...{ rows: () => rows, files: parts, store: () => h.store, newId: () => newId('doc') },
            ...{ documents: () => h.port('documentWork'), home: () => h.port('homeRepo') },
            ...{ roster: () => h.port('roster'), proposals: () => h.port('proposals') },
          }),
        ),
      );
      registerFacts('document', '*', []);
      registerSubjectRule('document', '*', null, folderSubjects);
      registerStoreAccess('document', (target) => accessIn(parts())(target));
      // A value of a file of others may be an address. It opens no page, and nobody vouches for it.
      registerLinks('document', () => [], { opens: false });
      registerBotCard('document', validateDocumentCard);
    },
  };
}
