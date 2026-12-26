import { dirname } from 'node:path';
import type { ToolContext } from '../../../src/tools/types.ts';
import type { Logger } from '../../../src/log.ts';
import type { Clock } from '../../../src/ports.ts';
import type { BlobStore, Store } from '../../../src/store/index.ts';
import { idMaker } from '../../../src/ids.ts';
import { DocumentEditor, type EditAsk, type Edited } from '../../../src/documents/editor.ts';
import { EditJournal } from '../../../src/documents/journal.ts';
import { ParserProcess } from '../../../src/documents/parser-process.ts';
import { writeFacts } from '../../../src/tools/files/document-writes.ts';
import type { KeptFiles } from '../../../src/tools/files/kept.ts';
import { OutsideFiles } from '../../../src/tools/files/outside.ts';
import type { FileParts } from '../../../src/tools/files/parts.ts';
import { FOLDER, keeperOf } from '../../support/kept-lab.ts';
import { NO_LABELS } from '../../support/temp-store.ts';
import { PlainRunner } from './runner.ts';

export interface Lab {
  editor: DocumentEditor;
  kept: KeptFiles;
  /** Changes the file with the yes of the owner, for this run of this thread. */
  edit(ask: EditAsk, of: { runId: string; threadId: string }): Promise<Edited>;
}

/** The editor and the keeper with the real store and files, and one folder that is open for writing: that of `file`. */
export function labOf(o: {
  root: string;
  file: string;
  store: () => Store;
  blobs: BlobStore;
  clock: Clock;
  log: Logger;
}): Lab {
  const { store, blobs, clock, file } = o;
  const kept = keeperOf(o);
  const at = (real: string) => ({ real, zone: 'folder_write' as const, folderId: FOLDER });
  const folder = { id: FOLDER, space: 'work', label: 'Papers', path: dirname(file) };
  const parts = {
    guard: { resolve: at, zoneOf: at, holdsClosed: () => false },
    folders: {
      list: () => [{ ...folder, access: 'write', editsCopied: false }],
      isAway: () => false,
      hold: () => ({ signal: new AbortController().signal, release: () => undefined }),
    },
    ...{ store, kept, room: () => undefined, workspaces: { open: () => Promise.resolve() } },
    labels: () => ({ ...NO_LABELS, private: true, untrusted: true }),
    addresses: () => Promise.resolve(new Set<string>()),
    diskOf: () => Promise.resolve('apfs'),
    placeOf: () => Promise.resolve({ state: 'own' }),
    outside: new OutsideFiles({ store, clock, quarantined: () => Promise.resolve(false) }),
  } as unknown as FileParts;
  const journal = new EditJournal({ clock, store, blobs: () => blobs, newId: idMaker(clock) });
  const parser = new ParserProcess({ folder: o.root, clock, sandbox: () => new PlainRunner() });
  const editor = new DocumentEditor({
    ...{ cloud: () => null, files: () => parts, store, parser, journal, clock, workbooksChecked: true },
  });
  return {
    ...{ editor, kept },
    async edit(ask, of) {
      const ctx = {
        ...{ ...of, space: 'work', clock, blobs },
        ...{ signal: new AbortController().signal, stopping: new AbortController().signal },
      } as unknown as ToolContext;
      const { target, payload } = await writeFacts({ files: parts, editor }, ask, ctx);
      return editor.run(ask, { ...ctx, approved: { target, payload } });
    },
  };
}
