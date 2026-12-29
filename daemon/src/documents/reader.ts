import type { JsonObject } from '@xinu/proto';
import type { CloudAccount, CloudFile, CloudFiles } from '../connections/files/types.ts';
import type { NamedFile } from '../connections/files/which.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { XinuError } from '../errors.ts';
import type { FileParts, Known } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolContext } from '../tools/types.ts';
import {
  type DocFile,
  type FolderPlace,
  type Looked,
  type PlainText,
  type ReadFor,
  docFile,
  folderFile,
  keptFile,
  lookIn,
  textFile,
} from './files.ts';
import type { DocFiles, Read, Reading } from './index.ts';
import type { DocFault } from './limits.ts';
import type { Ask } from './parse.ts';
import type { OnlineReads } from './online/reads.ts';
import { type OnlinePlace, type Snapshots, contentOf, onlineFile } from './online/source.ts';
import { tellingWaits } from './online/waiting.ts';
import { sourceOf } from './source-of.ts';
import type { WholeArgs, WholeTable } from './query/whole.ts';
import type { Separator } from './csv/read.ts';
import { type Answered, type ParserProcess, type ScansOfFile, Unread } from './parser-process.ts';
import type { ReadArgs } from './text.ts';

export type SheetAsk = Extract<Ask, { op: 'describe' | 'sample' | 'query' | 'find' }>;
/**
 * What a file answered, or why it did not, with where it comes from and the labels that this gives it. `path`: as `files`
 * names it, so that it begins with `/` for a file outside the workspace and for no other. Of a file online it is the
 * name, and `online` says where it is.
 */
export type Answer = { known: Known } & (
  | { path: string; answer: JsonObject; tag: string; place?: FolderPlace; online?: OnlinePlace }
  | { fault: DocFault }
);
/** A path on this Mac, or a file of an account in the cloud. */
export type DocSource = string | NamedFile;

/** Without `progress` nobody is told of a wait: a view that is read anew has no run (R-620). */
export type RowsFor = ReadFor & Pick<ToolContext, 'signal'> & Partial<Pick<ToolContext, 'progress'>>;

/** Tables of workbooks and CSV files, worked out by code (L45). */
export interface Workbooks {
  ask(from: DocSource, ask: SheetAsk, ctx: ToolContext): Promise<Answer>;
  /** Every row of one table for code that writes them down. `tag`: the digest of what was read. */
  rows(from: DocSource | PlainText, o: WholeArgs & { separator?: Separator }, ctx: RowsFor): Promise<Whole>;
  /** The facts of a file in a folder of the owner, for code that waits for it to change. Nothing of it is read. */
  look(space: string, at: FolderPlace): Looked | Promise<Looked>;
  /** `rows` of such a file when no run has asked. Null: it cannot be read now. */
  rowsAt(at: FolderPlace, o: WholeArgs, w: { space: string; signal: AbortSignal }): Promise<Whole | null>;
  /** The same of a file online, as the service has just told of it. */
  rowsOnline(a: CloudAccount, file: CloudFile, o: WholeArgs, signal: AbortSignal): Promise<Whole>;
}
/** `place`: where it lies in a folder of the owner. `online`: which file of which account it is, and its name. */
export type Whole = { known: Known } & (
  | { tag: string; table: WholeTable; place?: FolderPlace; online?: OnlinePlace & { name: string } }
  | { fault: DocFault }
);
/** The text of Word files, decks and PDF files (L45). */
export interface DocText {
  read(from: DocSource, o: ReadArgs, ctx: ToolContext): Promise<Answer>;
  /** The pages of a PDF that are pictures. Null for a file that says nothing of its pages, as one with a password. */
  bare(path: string, ctx: ToolContext): Promise<{ pages: number[]; total: number } | null>;
  /** The words of its scanned pages are there now, so its entries for the search are made again. */
  again(tag: string, at: Pick<ToolContext, 'space' | 'threadId' | 'blobs'>): void;
}
/** Gives the words of scanned pages, where a part of the daemon reads such (L48b). */
export type ScansOf = (tag: string, at: Pick<ToolContext, 'space' | 'threadId'>) => Record<number, string>;

export interface ReaderParts {
  files: () => FileParts;
  store: () => Store;
  parser: ParserProcess;
  references: DocFiles;
  /** Null while no account can be connected. */
  cloud: () => CloudFiles | null;
  seen: Snapshots;
  /** Which files online each conversation has read. */
  reads: OnlineReads;
  /** Makes something after this, for which nobody waits. */
  later: (job: (signal: AbortSignal) => Promise<void>) => void;
  scans?: ScansOf;
}
/** Where somebody asks. */
type Place = Pick<ToolContext, 'space' | 'threadId'>;
/** What entries are made for: a file that is known, or one that came with this message. */
type Wanted = { id: string } | { message: string };

const NOTHING: Known = {
  origin: 'untrusted',
  labels: { ...NONE, private: true, untrusted: true, privateSources: ['unknown-file'] },
};

/** What two files bring along together. */
const both = (a: Known, b: Known | undefined): Known =>
  b === undefined
    ? a
    : { origin: a.origin === 'untrusted' ? a.origin : b.origin, labels: unionLabels(a.labels, b.labels) };

export class DocumentReader implements Workbooks, DocText {
  readonly #p: ReaderParts;

  constructor(p: ReaderParts) {
    this.#p = p;
  }

  ask(from: DocSource, ask: SheetAsk, ctx: ToolContext): Promise<Answer> {
    return this.#told(from, ask, ctx);
  }
  /** An answer that a bot reads. From then on this conversation may change the file, as far as that is online. */
  async #told(from: DocSource, ask: Ask, ctx: ToolContext): Promise<Answer> {
    const got = await this.#answer(from, ask, ctx);
    if ('tag' in got && got.online !== undefined) this.#p.reads.note(ctx.threadId, got.online, got.tag);
    return got;
  }
  async rows(
    from: DocSource | PlainText,
    o: WholeArgs & { separator?: Separator },
    ctx: RowsFor,
  ): Promise<Whole> {
    const got = await this.#answer(from, { op: 'rows', ...o }, ctx);
    return 'fault' in got
      ? got
      : {
          ...{ known: got.known, tag: got.tag, table: got.answer as unknown as WholeTable },
          ...(got.place === undefined ? {} : { place: got.place }),
          ...(got.online === undefined ? {} : { online: { ...got.online, name: got.path } }),
        };
  }
  look(space: string, at: FolderPlace): Promise<Looked> {
    return lookIn(this.#p.files(), space, at);
  }
  async rowsAt(
    at: FolderPlace,
    o: WholeArgs,
    { space, signal }: { space: string; signal: AbortSignal },
  ): Promise<Whole | null> {
    const file = await folderFile(this.#p.files(), space, at);
    if (file === null) return null;
    const got = await this.#whole(file, o, signal);
    return 'fault' in got ? got : { ...got, place: at };
  }
  async rowsOnline(a: CloudAccount, file: CloudFile, o: WholeArgs, signal: AbortSignal): Promise<Whole> {
    const cloud = this.#p.cloud();
    if (cloud === null) throw new XinuError('paused', 'accounts are off');
    const read = await contentOf(cloud, { ...a, label: '' }, file, { signal });
    const got = await this.#whole(read, o, signal);
    return 'fault' in got ? got : { ...got, online: { ...read.online, name: read.name } };
  }
  /** Every row, when no run has asked. */
  async #whole(
    file: DocFile,
    o: WholeArgs,
    signal: AbortSignal,
  ): Promise<{ known: Known } & ({ tag: string; table: WholeTable } | { fault: DocFault })> {
    try {
      const got = await this.#p.parser.ask(file, {
        ...{ ask: { op: 'rows', ...o }, withEntries: false, isUrgent: false, signal },
      });
      return {
        ...{ known: await file.knownOf(got.tag), tag: got.tag },
        table: got.answer as unknown as WholeTable,
      };
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      return { known: NOTHING, fault: e.fault };
    }
  }
  read(from: DocSource, o: ReadArgs, ctx: ToolContext): Promise<Answer> {
    return this.#told(from, { op: 'read', ...o }, ctx);
  }
  async bare(path: string, ctx: ToolContext): Promise<{ pages: number[]; total: number } | null> {
    const file = await docFile(this.#p.files(), path, ctx);
    try {
      const o = { ask: { op: 'bare' }, withEntries: false, isUrgent: true, signal: ctx.signal } as const;
      return (await this.#p.parser.ask(file, o)).answer as unknown as { pages: number[]; total: number };
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      return null;
    }
  }

  /** Gives the words of scanned pages to a question about these bytes. */
  #scans(at: Place): { scans?: ScansOfFile } {
    const { scans } = this.#p;
    return scans === undefined ? {} : { scans: (tag) => scans(tag, at) };
  }

  async #answer(from: DocSource | PlainText, ask: Ask, ctx: RowsFor): Promise<Answer> {
    const file: DocFile & { online?: OnlinePlace } =
      typeof from === 'object' && 'text' in from ? textFile(from) : await this.#file(from, ctx);
    const second = await this.#second(ask, ctx);
    const { signal } = ctx;
    // The whole workbook is worked out for a map anyway. The text of a document is read after the answer.
    const withEntries = ask.op === 'describe';
    const reading = this.#p.references.begin();
    try {
      const got = await this.#p.parser.ask(file, {
        ...{ ask, withEntries, isUrgent: true, signal, ...this.#scans(ctx) },
        ...(second === null ? {} : { other: second }),
      });
      const own = await file.knownOf(got.tag);
      const known = both(own, await second?.knownOf(got.otherTag ?? ''));
      // What is kept of this file has the labels of it alone.
      const made = this.#note(file, { ...got, known: own }, ctx.space, reading);
      if (ask.op === 'read' && made?.wantsEntries === true)
        this.#p.later((s) => this.#index(file, ctx, s, { id: made.id }));
      const { place, online } = file;
      return {
        ...{ known, path: file.name, answer: got.answer, tag: got.tag },
        ...(place === undefined ? {} : { place }),
        ...(online === undefined ? {} : { online }),
      };
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      const known = e.tag === '' ? NOTHING : await file.knownOf(e.tag);
      return { known: both(known, second === null ? undefined : NOTHING), fault: e.fault };
    } finally {
      this.#p.references.end(reading);
    }
  }

  async #file(from: DocSource, ctx: RowsFor): Promise<DocFile & { online?: OnlinePlace }> {
    if (typeof from === 'string') return docFile(this.#p.files(), from, ctx);
    const cloud = this.#p.cloud();
    const file = await tellingWaits(cloud, ctx, this.#p.store, () => onlineFile(cloud, from, ctx));
    this.#p.seen.put(file);
    return file;
  }

  /** The other file that a lookup reads its table from. */
  async #second(ask: Ask, ctx: RowsFor): Promise<DocFile | null> {
    const source = ask.op === 'query' ? ask.query.lookup?.source : undefined;
    if (source === undefined) return null;
    return this.#file(sourceOf(source), ctx);
  }

  /** Reads a file once for the search alone. What it is for can be gone by now. */
  async #index(file: DocFile, at: Place, signal: AbortSignal, of: Wanted): Promise<void> {
    const { parser, references } = this.#p;
    if ('id' in of && !references.isKept(of.id)) return;
    const reading = references.begin('message' in of ? of.message : undefined);
    try {
      const got = await parser.ask(file, {
        ...{ ask: { op: 'index' }, withEntries: true, isUrgent: false, signal, ...this.#scans(at) },
      });
      this.#note(file, { ...got, known: await file.knownOf(got.tag) }, at.space, reading);
    } catch (e) {
      // A file that cannot be read has nothing to find. Whoever asks for it is told why.
      if (!(e instanceof Unread)) throw e;
    } finally {
      references.end(reading);
    }
  }

  #note(
    file: DocFile,
    got: Answered & { known: Known },
    space: string,
    reading: Reading,
  ): { id: string; wantsEntries: boolean } | null {
    const { references } = this.#p;
    const reference = file.reference(got.tag);
    if (reference === null) return null;
    const { known } = got;
    // What is kept of it no longer says that it is the owner's own: nobody looks at the file again before it is found.
    const labels = unionLabels(known.labels, { ...NONE, untrusted: known.origin === 'untrusted' });
    const { tag, kind } = got;
    const read: Read = { reference, space, name: file.name, kind, tag, labels };
    const noted = references.note(read, reading);
    if (noted?.wantsEntries === true && got.entries !== undefined)
      references.give(noted.id, read, got.entries);
    return noted;
  }

  /** A file has come with a message of the owner: its entries are made without a word of a model (rule 13). */
  arrived(o: Place & Pick<ToolContext, 'blobs'> & { digest: string; name: string; message: string }): void {
    this.#make(o, { message: o.message });
  }
  again(tag: string, at: Place & Pick<ToolContext, 'blobs'>): void {
    // A file that lies elsewhere gets its new entries with the next reading.
    const known = this.#p.references.outdate(tag, at);
    if (known !== null) this.#make({ ...at, digest: tag, name: known.name }, { id: known.id });
  }

  /** Makes the entries of a kept file later, where they are missing. */
  #make(o: Place & Pick<ToolContext, 'blobs'> & { digest: string; name: string }, of: Wanted): void {
    const message = 'message' in of ? of.message : undefined;
    const file = keptFile(this.#p, o.digest, o, o.name);
    const reference = file.reference(o.digest);
    const isMissing = (): boolean =>
      reference !== null && this.#p.references.lacks(o.space, reference, o.digest, message);
    if (isMissing())
      this.#p.later((signal) => (isMissing() ? this.#index(file, o, signal, of) : Promise.resolve()));
  }
}
