import type { JsonObject } from '@xinu/proto';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { FileParts, Known } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolContext } from '../tools/types.ts';
import { type DocFile, docFile, keptFile } from './files.ts';
import type { DocFiles, Read, Reading } from './index.ts';
import type { DocFault } from './limits.ts';
import type { Ask } from './parse.ts';
import { type Answered, type ParserProcess, Unread } from './parser-process.ts';
import type { ReadArgs } from './text.ts';

export type SheetAsk = Extract<Ask, { op: 'describe' | 'sample' | 'query' | 'find' }>;
/** What a file answered, or why it did not, with where it comes from and the labels that this gives it. */
/** `path`: as `files` names it, so that it begins with `/` for a file outside the workspace and for no other. */
export type Answer = { known: Known } & ({ path: string; answer: JsonObject } | { fault: DocFault });

/** Tables of workbooks and CSV files, worked out by code (L45). */
export interface Workbooks {
  ask(path: string, ask: SheetAsk, ctx: ToolContext): Promise<Answer>;
}
/** The text of Word files, decks and PDF files (L45). */
export interface DocText {
  read(path: string, o: ReadArgs, ctx: ToolContext): Promise<Answer>;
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
  /** Makes something after this, for which nobody waits. */
  later: (job: (signal: AbortSignal) => Promise<void>) => void;
  scans?: ScansOf;
}

const NOTHING: Known = {
  origin: 'untrusted',
  labels: { ...NONE, private: true, untrusted: true, privateSources: ['unknown-file'] },
};

export class DocumentReader implements Workbooks, DocText {
  readonly #p: ReaderParts;

  constructor(p: ReaderParts) {
    this.#p = p;
  }

  ask(path: string, ask: SheetAsk, ctx: ToolContext): Promise<Answer> {
    return this.#answer(path, ask, ctx);
  }
  read(path: string, o: ReadArgs, ctx: ToolContext): Promise<Answer> {
    return this.#answer(path, { op: 'read', ...o }, ctx);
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
  #scans(at: Pick<ToolContext, 'space' | 'threadId'>): { scans?: (tag: string) => Record<number, string> } {
    const { scans } = this.#p;
    return scans === undefined ? {} : { scans: (tag) => scans(tag, at) };
  }

  async #answer(path: string, ask: Ask, ctx: ToolContext): Promise<Answer> {
    const file = await docFile(this.#p.files(), path, ctx);
    const { signal } = ctx;
    // The whole workbook is worked out for a map anyway. The text of a document is read after the answer.
    const withEntries = ask.op === 'describe';
    const reading = this.#p.references.begin();
    try {
      const got = await this.#p.parser.ask(file, {
        ...{ ask, withEntries, isUrgent: true, signal, ...this.#scans(ctx) },
      });
      const known = await file.knownOf(got.tag);
      const made = this.#note(file, { ...got, known }, ctx.space, reading);
      if (ask.op === 'read' && made?.wantsEntries === true)
        this.#p.later((s) => this.#index(file, ctx, s, made.id));
      return { known, path: file.name, answer: got.answer };
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      return { known: e.tag === '' ? NOTHING : await file.knownOf(e.tag), fault: e.fault };
    } finally {
      this.#p.references.end(reading);
    }
  }

  /** Reads a file once for the search alone. `id`: the reference that it is for, which may be gone by now. */
  async #index(
    file: DocFile,
    at: Pick<ToolContext, 'space' | 'threadId'>,
    signal: AbortSignal,
    id?: string,
  ): Promise<void> {
    const { parser, references } = this.#p;
    if (id !== undefined && !references.isKept(id)) return;
    const reading = references.begin();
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
  arrived(o: Pick<ToolContext, 'space' | 'threadId' | 'blobs'> & { digest: string; name: string }): void {
    const file = keptFile(this.#p, o.digest, o, o.name);
    const reference = file.reference(o.digest);
    const isMissing = (): boolean =>
      reference !== null && this.#p.references.lacks(o.space, reference, o.digest);
    if (isMissing())
      this.#p.later((signal) => (isMissing() ? this.#index(file, o, signal) : Promise.resolve()));
  }

  again(tag: string, at: Pick<ToolContext, 'space' | 'threadId' | 'blobs'>): void {
    // A file that lies elsewhere gets its new entries with the next reading.
    const name = this.#p.references.outdate(tag, at);
    if (name !== null) this.arrived({ ...at, digest: tag, name });
  }
}
