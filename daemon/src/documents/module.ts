import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { MessageBlock } from '@xinu/proto';
import type { DaemonModule, Host } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerSystemJob } from '../engine/module.ts';
import { registerFacts, registerStoreAccess, registerSubjectRule } from '../policy/index.ts';
import type { PurgePlace } from '../ports.ts';
import type { EventRow } from '../store/index.ts';
import { folderSubjects } from '../tools/files/files-write.ts';
import { accessIn } from '../tools/files/place.ts';
import { registerFilePreview } from '../tools/files/previews.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { docTool } from '../tools/doc/doc.ts';
import { sheetTool } from '../tools/sheet/sheet.ts';
import type {} from '../tools/shell/module.ts';
import type { ToolContext } from '../tools/types.ts';
import type { SandboxRunner } from '../tools/shell/runner.ts';
import { DocumentEditor, type Formats } from './editor.ts';
import { docFile, madeFile } from './files.ts';
import { EditJournal } from './journal.ts';
import { registerLinks } from '../web/address-record.ts';
import { DocFiles, type EntryIndex } from './index.ts';
import { documentLinks } from './links.ts';
import { OnlineEditor } from './online/editor.ts';
import { ExcelProof } from './online/proof.ts';
import { OnlineReads } from './online/reads.ts';
import { Snapshots } from './online/source.ts';
import { ParserProcess } from './parser-process.ts';
import { type DocText, DocumentReader, type Workbooks } from './reader.ts';
import type { Change } from './work.ts';

declare module '../host.ts' {
  interface PortMap {
    workbooks: Workbooks;
    docText: DocText;
    /** For jobs that change or make files and publish the result themselves (L50). */
    documentWork: DocumentWork;
    /** Bytes of new and changed documents, for code that publishes them itself. */
    formats: Formats;
  }
}

export interface WholeFile {
  name: string;
  bytes: Buffer;
  tag: string;
}
/** The process that reads and writes documents, and the keeper of what bots have changed. */
export interface DocumentWork {
  work: ParserProcess['work'];
  /** All words of a document that is no file of anybody yet. Nothing of it is written down. */
  words: (file: { name: string; bytes: Uint8Array }, signal: AbortSignal) => Promise<string>;
  /** A file as this conversation may see it, whole. */
  bytesOf: (path: string, ctx: ToolContext) => Promise<WholeFile>;
  /** The same with the change, checked by a second process, for whoever keeps it. Null: a place was not found in it. */
  filled: (file: WholeFile, change: Change, ctx: ToolContext) => Promise<Buffer | null>;
  /** Whether a bot has changed the file with this digest, so that no old signature may stand beside it (R-548). */
  isAltered: (tag: string) => boolean;
  /** Writes checked bytes to a place of the owner, under a new name and with a version to go back to. */
  editor: DocumentEditor;
  /** The same for files at a service. */
  online: OnlineEditor;
}

/** Who reads what, for the words beside an attachment. */
const READ_BY: Record<string, string> = {
  ...{ '.xlsx': 'sheet', '.xlsm': 'sheet', '.ofx': 'sheet', '.qfx': 'sheet' },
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
  /** For tests: `WORKBOOKS_CHECKED` otherwise. */
  workbooksChecked?: boolean;
}

/**
 * Whether an existing workbook is changed in its place; off, the change goes into a copy beside it. On since 2027-01-01
 * by the owner's decision. Still owed: edited workbooks opened by hand in Excel and in Numbers, with nothing to repair
 * and nothing lost (E20).
 */
const WORKBOOKS_CHECKED = true;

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

  /** Beside everything else, as it waits for a service most of the time. Nobody waits for it but the end. */
  const beside = new Set<Promise<void>>();
  function besides(h: Host, name: string, job: (signal: AbortSignal) => Promise<void>): void {
    if (stopping.signal.aborted) return;
    const mine = job(stopping.signal)
      .catch((e: unknown) => {
        if (!stopping.signal.aborted) h.log.error(name, e);
      })
      .finally(() => beside.delete(mine));
    beside.add(mine);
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
        reader?.arrived({ ...at, digest: b.blob, name: b.name, message: id });
      }
    }
  }

  return {
    name: 'documents',
    core: false,
    requires: ['toolRegistry'],
    wants: ['fileParts', 'sandbox'],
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
      const journal = new EditJournal({
        ...{ clock: h.clock, store: () => h.store, blobs: () => h.port('blobs'), newId: idMaker(h.clock) },
      });
      const parser = new ParserProcess({
        ...{ folder: o.folder, clock: h.clock, sandbox: () => o.sandbox ?? proven(h) },
        isOurFlag: (tag) => journal.isOurFlag(tag),
        onNoAnswer: (why, at) => h.log.info('documents.no_answer', { why, at }),
      });
      const seen = new Snapshots(h.clock);
      const reads = new OnlineReads({ clock: h.clock, store: () => h.store });
      const made = new DocumentReader({
        ...{ cloud: () => h.optional('cloudFiles'), seen, reads },
        ...{ files: parts, store: () => h.store, references, later: (job) => later(h, job), parser },
        scans: (tag, at) => h.optional('pictures')?.pageTexts(tag, at) ?? {},
      });
      const editor = new DocumentEditor({
        ...{ files: parts, store: () => h.store, parser, journal, clock: h.clock },
        cloud: () => h.optional('cloudFiles'),
        workbooksChecked: o.workbooksChecked ?? WORKBOOKS_CHECKED,
      });
      const proof = new ExcelProof({
        ...{ cloud: () => h.optional('cloudFiles'), documents: editor, parser, clock: h.clock },
      });
      const online = new OnlineEditor({
        ...{ cloud: () => h.optional('cloudFiles'), files: parts, clock: h.clock },
        ...{
          parser,
          journal,
          reads,
          seen,
          stopping: stopping.signal,
          store: () => h.store,
          documents: editor,
        },
        reconcile: (actionId) => h.port('effects').reconcile(actionId),
        wantsProof: (account) => besides(h, 'documents.excel_proof', (signal) => proof.find(account, signal)),
      });
      reader = made;
      h.provide('workbooks', made);
      h.provide('docText', made);
      h.provide('documentWork', {
        work: (files, how) => parser.work(files, how),
        async words({ name, bytes }, signal) {
          const how = { ask: { op: 'index' }, withEntries: true, isUrgent: true, signal } as const;
          const { entries } = await parser.ask(madeFile(name, bytes), how);
          return (entries?.entries ?? []).map((e) => e.text).join('\n');
        },
        async bytesOf(path, ctx) {
          const file = await docFile(parts(), path, ctx);
          const dir = await mkdtemp(join(tmpdir(), 'xinu-file-'));
          try {
            const to = join(dir, 'file');
            const { tag } = await file.copy(to);
            return { name: basename(file.name), bytes: await readFile(to), tag };
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        },
        async filled({ name, bytes, tag }, change, ctx) {
          const { bytes: made, told } = await editor.changed(madeFile(name, bytes), change, ctx, tag);
          return Array.isArray(told['notFound']) && told['notFound'].length > 0 ? null : made;
        },
        isAltered: (tag) => journal.isAltered(tag),
        ...{ editor, online },
      });
      h.provide('formats', {
        build: (file, how) => editor.build(file, how),
        read: (path, args, ctx) => made.read(path, args, ctx),
        patch: (file, change, signal) => editor.patch(file, change, signal),
      });
      h.extend('toolRegistry', (r) => {
        r.register(sheetTool({ files: parts, workbooks: made, editor, online }));
        r.register(docTool({ files: parts, text: made, editor, online }));
      });
      for (const tool of ['sheet', 'doc']) {
        registerFacts(tool, '*', []);
        registerSubjectRule(tool, '*', null, folderSubjects);
        registerStoreAccess(tool, (target) =>
          target['online'] === true ? online.access(target) : accessIn(parts())(target),
        );
        // An address in a document of the owner may stand in another one. It opens no page.
        registerLinks(tool, documentLinks, { opens: false });
      }
      for (const [suffix, by] of Object.entries(READ_BY))
        registerFilePreview(suffix, () => Promise.resolve(null), by);
      registerSystemJob('documents.upkeep', 'every@10m', async () => {
        references.tidy();
        seen.tidy();
        reads.tidy();
        await editor.tidy();
      });
    },
    work(h, t) {
      const undo = h.store.onCommit((events) => (t.live() ? saw(h, events) : undefined));
      for (const s of [t.signal, stopping.signal]) s.addEventListener('abort', undo, { once: true });
      return Promise.resolve();
    },
    async stop() {
      stopping.abort();
      await Promise.all([work, ...beside]);
    },
  };
}
