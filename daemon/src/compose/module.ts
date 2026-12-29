import { validateDocumentCard } from '@xinu/proto/validators';
import type { DaemonModule } from '../host.ts';
import { XinuError } from '../errors.ts';
import { idMaker } from '../ids.ts';
import { pictureDesk } from '../pictures/desk.ts';
import { registerFacts, registerStoreAccess, registerSubjectRule } from '../policy/index.ts';
import { dataDir } from '../store/datadir.ts';
import { registerBotCard } from '../tools/bot-cards.ts';
import { folderSubjects } from '../tools/files/files-write.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { accessIn } from '../tools/files/place.ts';
import { registerLinks } from '../web/address-record.ts';
import type { PictureParts } from './pictures.ts';
import { DocRows } from './rows.ts';
import { documentTool } from './tool.ts';

export interface ComposeOptions {
  /** The folder of the daemon. */
  folder: string;
  /** Draws a stored picture. Left out: Xinu Host does. */
  draw?: PictureParts['draw'];
}
/** Letters, reports and contracts from blocks and sources, checked by code and kept in versions (L51a). */
export function composeModule(o: ComposeOptions): DaemonModule {
  return {
    name: 'compose',
    core: false,
    requires: ['toolRegistry', 'fileParts', 'documentWork', 'homeRepo', 'proposals', 'roster'],
    wire(h) {
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const parts = (): FileParts => files ?? h.port('fileParts');
      const newId = idMaker(h.clock);
      const folder = dataDir(o.folder).blobs;
      const draw = (blob: string): Promise<{ sha256: string }> => {
        if (h.optional('helper') === null)
          throw new XinuError('tool_failed', 'Xinu Host draws the pictures, and it does not run now');
        return pictureDesk(h, folder).desk.photo(blob);
      };
      const rows = new DocRows(
        () => h.store,
        () => h.port('blobs'),
      );
      h.extend('toolRegistry', (r) =>
        r.register(
          documentTool({
            ...{ rows: () => rows, files: parts, store: () => h.store, newId: () => newId('doc') },
            pictures: { files: parts, folder, draw: o.draw ?? draw },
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
