import type { DaemonModule, Host } from '../../host.ts';
import type { Clock } from '../../ports.ts';
import type { DataDir } from '../../store/datadir.ts';
import { VoiceBook } from '../../voices/book.ts';
import { audiencesIn } from '../../voices/resolve.ts';
import { idMaker } from '../../ids.ts';
import { FREE_DISK, freeAt } from '../disk-room.ts';
import { registerFacts } from '../../policy/index.ts';
import { folderImporter } from './import-folder.ts';
import { offerTool } from './offer-tool.ts';

/** So often what is a day old is looked for. */
const TIDY_MS = 60 * 60 * 1000;

export interface ImporterOptions {
  dir: DataDir;
  version: () => string;
  /** The bytes that are free where a folder is. A test says another number. */
  free?: (folder: string) => number;
}

/** Brings over an earlier assistant (L15), above the bots, their memory and the people of the owner's mail. */
export function importerModule({ dir, version, free = freeAt }: ImporterOptions): DaemonModule {
  let host: Host | null = null;
  let next: ReturnType<Clock['setTimer']> | null = null;
  function tidy(h: Host): void {
    next?.cancel();
    try {
      h.port('importers').tidy('folder');
    } catch (e) {
      h.log.error('importer.tidy', e);
    }
    next = h.clock.setTimer(TIDY_MS, () => tidy(h));
  }
  return {
    name: 'importer',
    core: false,
    requires: [
      'importers',
      'proposals',
      'homeRepo',
      'roster',
      'oldMemory',
      'blobs',
      'toolRegistry',
      'indexer',
    ],
    wire(h) {
      host = h;
      const { clock } = h;
      const newId = idMaker(clock);
      const home = () => h.port('homeRepo');
      const book = new VoiceBook(home);
      h.extend('importers', (i) =>
        i.register(
          folderImporter({
            ...{ clock, own: dir.root },
            store: () => h.store,
            log: () => h.log,
            blobs: () => h.port('blobs'),
            proposals: () => h.port('proposals'),
            memory: () => h.port('oldMemory'),
            words: () => h.optional('fileWords'),
            redactor: () => h.port('redactor'),
            newId,
            indexer: () => h.port('indexer'),
            makers: () => ({ home, roster: h.port('roster'), clock, newId, version }),
            audiences: (r, space) => audiencesIn(book.voices(r), space),
            room: () => free(dir.root) >= FREE_DISK,
          }),
        ),
      );
      h.extend('toolRegistry', (r) => r.register(offerTool({ roster: () => h.port('roster') })));
      registerFacts('earlier_assistant', '*', []);
    },
    /** What a stop has cut off goes on, and nobody waits for it. */
    work(h) {
      void h.port('importers').again('folder');
      tidy(h);
      return Promise.resolve();
    },
    async stop() {
      next?.cancel();
      await host?.port('importers').close();
    },
  };
}
