import type { Labels } from '@xinu/proto';
import type { EntryIndex } from '../documents/index.ts';
import { registerSystemJob } from '../engine/module.ts';
import type { DaemonModule, Host } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { dataDir } from '../store/datadir.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { registerLinks } from '../web/address-record.ts';
import { lookLinks, lookTool } from '../tools/look/look.ts';
import { pictureTool } from '../tools/picture/picture.ts';
import type {} from '../runtime/module.ts';
import { type PictureDesk, pictureDesk } from './desk.ts';
import { PictureIndex, type PicturePlace } from './index.ts';
import { idMaker } from '../ids.ts';
import { PictureMaking } from './make/maker.ts';
import { MadeRows } from './make/rows.ts';
import { PictureService } from './service.ts';
import type {} from './types.ts';

export interface PicturesOptions {
  /** The data folder. */
  folder: string;
  /** The search that the entries go to. Without it pictures are read and nothing is indexed. */
  search?: (h: Host) => EntryIndex | null;
  /** Takes the place where a purge finds what this module keeps. */
  places?: (h: Host, place: PicturePlace) => void;
}

/** What models get of pictures, what is written down of them, the tool that looks again (L48b) and the one that makes some (X57). */
export function picturesModule(o: PicturesOptions): DaemonModule {
  let desk: PictureDesk | null = null;
  return {
    name: 'pictures',
    core: false,
    requires: ['helper', 'toolRegistry', 'budget'],
    wants: ['modelClient', 'fileParts'],
    wire(h) {
      const { clock } = h;
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const parts = (): FileParts => files ?? h.port('fileParts');
      const log = () => h.log;
      const store = () => h.store;
      const blobs = () => h.port('blobs');
      const redactor = () => h.port('redactor');
      const folder = dataDir(o.folder).blobs;
      const { desk: made, rows } = pictureDesk(h, folder);
      const labels = (threadId: string): Labels => h.port('labels').read(threadId).labels;
      const index = new PictureIndex({ clock, store, rows, search: () => o.search?.(h) ?? null });
      desk = made;
      const client = () => h.port('modelClient');
      const pictures = new PictureService({
        ...{ clock, log, redactor, blobs, rows, desk: made, index, client, labels },
        budget: () => h.port('budget'),
        allowed: () => h.port('allowedChain'),
        control: () => h.optional('modelControl'),
        choice: () => h.optional('modelChoice'),
        prices: () => h.port('prices'),
      });
      h.provide('pictures', pictures);
      o.places?.(h, index.purgePlace());
      h.extend('toolRegistry', (r) =>
        r.register(
          lookTool({
            ...{ files: parts, client, redactor, pictures, desk: made, rows, index, folder },
            budget: () => h.port('budget'),
            docText: () => h.optional('docText'),
            labels,
          }),
        ),
      );
      const making = new PictureMaking({
        ...{ client, redactor, store, blobs, pictures, rows, labels, log },
        makers: () => h.port('pictureMakers'),
        allowed: () => h.port('allowedChain'),
        budget: () => h.port('budget'),
        workspaces: () => parts().workspaces,
        made: new MadeRows({ store, clock, newId: idMaker(clock) }),
      });
      h.extend('toolRegistry', (r) =>
        r.register(pictureTool({ making, store, labels, folder, files: parts })),
      );
      registerFacts('look', '*', []);
      registerFacts('picture', '*', []);
      registerLinks('look', lookLinks, { opens: false });
      registerSystemJob('pictures.upkeep', 'every@10m', () =>
        Promise.try(() => {
          rows.tidy((t, id) => index.drop(t, id));
          index.tidy();
          for (const blob of rows.judgeAgain()) for (const { id } of rows.of(blob)) index.give(id);
        }),
      );
    },
    async stop() {
      await desk?.stop();
    },
  };
}
