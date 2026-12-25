import { extname } from 'node:path';
import type { MessageBlock } from '@xinu/proto';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerSystemJob } from '../engine/module.ts';
import { registerFacts } from '../policy/index.ts';
import type { PurgePlace } from '../ports.ts';
import type { EventRow } from '../store/index.ts';
import { registerFilePreview } from '../tools/files/previews.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { docTool } from '../tools/doc/doc.ts';
import { sheetTool } from '../tools/sheet/sheet.ts';
import type {} from '../tools/shell/module.ts';
import type { SandboxRunner } from '../tools/shell/runner.ts';
import { registerLinks } from '../web/address-record.ts';
import { DocFiles, type EntryIndex } from './index.ts';
import { documentLinks } from './links.ts';
import { ParserProcess } from './parser-process.ts';
import { type DocText, DocumentReader, type Workbooks } from './reader.ts';

declare module '../host.ts' {
  interface PortMap {
    workbooks: Workbooks;
    docText: DocText;
  }
}

/** Who reads what, for the words beside an attachment. */
const READ_BY: Record<string, string> = {
  ...{ '.xlsx': 'sheet', '.xlsm': 'sheet' },
  ...{ '.docx': 'doc', '.pptx': 'doc', '.pdf': 'doc' },
};
const READABLE = new Set([...Object.keys(READ_BY), '.csv', '.tsv']);
/** Files that wait for their entries. More come when somebody uses them. */
const MOST_LATER = 100;

export interface DocumentsOptions {
  /** The data folder. */
  folder: string;
  /** For tests: another search than that of the memory, which the entries go to. */
  search?: () => EntryIndex | null;
  /** For tests: who else takes the place where a purge finds what this module keeps. */
  places?: (h: Host, place: PurgePlace) => void;
  /** For tests on machines that have no sandbox. */
  sandbox?: SandboxRunner;
}

/** The sandbox, once the first look of its module has shown that it holds. */
async function proven(h: Host): Promise<SandboxRunner> {
  await h.need('core-shell');
  return h.port('sandbox');
}

/** Workbooks, CSV, Word files, decks and PDF files, read in a process that has nothing but the file (L45). */
export function documentsModule(o: DocumentsOptions): DaemonModule {
  let reader: DocumentReader | null = null;
  const stopping = new AbortController();
  let waiting = 0;
  let work: Promise<void> = Promise.resolve();

  /** One after the other, so that a call of a bot never waits for more than one of them. */
  function later(h: Host, job: (signal: AbortSignal) => Promise<void>): void {
    if (stopping.signal.aborted || waiting >= MOST_LATER) return;
    waiting++;
    work = work
      .then(() => (stopping.signal.aborted ? undefined : job(stopping.signal)))
      .catch((e: unknown) => {
        if (!stopping.signal.aborted) h.log.error('documents.index', e);
      })
      .finally(() => waiting--);
  }

  function saw(h: Host, events: readonly EventRow[]): void {
    for (const e of events) {
      if (e.type !== 'message.created') continue;
      const { id } = (e.payload as { message: { id: string } }).message;
      const row = h.store.readTx((r) =>
        r
          .prepare(
            `SELECT m.blocks, m.thread_id, t.space FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE m.id = ? AND m.role = 'owner'`,
          )
          .get([id]),
      );
      if (row === undefined) continue;
      const blocks = JSON.parse(String(row['blocks'])) as MessageBlock[];
      for (const b of blocks) {
        if (b.type !== 'attachment' || !READABLE.has(extname(b.name).toLowerCase())) continue;
        const at = {
          space: String(row['space']),
          threadId: String(row['thread_id']),
          blobs: h.port('blobs'),
        };
        reader?.arrived({ ...at, digest: b.blob, name: b.name });
      }
    }
  }

  return {
    name: 'documents',
    core: false,
    requires: ['toolRegistry', 'fileParts', 'sandbox'],
    wire(h) {
      let files: FileParts | null = null;
      h.extend('fileParts', (p) => (files = p));
      const parts = (): FileParts => files ?? h.port('fileParts');
      const references = new DocFiles({
        ...{ clock: h.clock, store: () => h.store, newId: idMaker(h.clock) },
        search: () => (o.search === undefined ? h.optional('indexer') : o.search()),
      });
      const place = references.purgePlace();
      h.extend('purger', (p) => p.place(place));
      o.places?.(h, place);
      const made = new DocumentReader({
        ...{ files: parts, store: () => h.store, references, later: (job) => later(h, job) },
        scans: (tag, at) => h.optional('pictures')?.pageTexts(tag, at) ?? {},
        parser: new ParserProcess({
          folder: o.folder,
          clock: h.clock,
          sandbox: () => o.sandbox ?? proven(h),
        }),
      });
      reader = made;
      h.provide('workbooks', made);
      h.provide('docText', made);
      h.extend('toolRegistry', (r) => {
        r.register(sheetTool({ files: parts, workbooks: made }));
        r.register(docTool({ files: parts, text: made }));
      });
      for (const tool of ['sheet', 'doc']) {
        registerFacts(tool, '*', []);
        // An address in a document of the owner may stand in another one. It opens no page.
        registerLinks(tool, documentLinks, { opens: false });
      }
      for (const [suffix, by] of Object.entries(READ_BY))
        registerFilePreview(suffix, () => Promise.resolve(null), by);
      registerSystemJob('documents.upkeep', 'every@10m', () => Promise.try(() => references.tidy()));
    },
    work(h, t) {
      const undo = h.store.onCommit((events) => (t.live() ? saw(h, events) : undefined));
      for (const s of [t.signal, stopping.signal]) s.addEventListener('abort', undo, { once: true });
      return Promise.resolve();
    },
    async stop() {
      stopping.abort();
      await work;
    },
  };
}
