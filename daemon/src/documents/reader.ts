import type { JsonObject } from '@xinu/proto';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { FileParts, Known } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import type { ToolContext } from '../tools/types.ts';
import { type DocFile, docFile, keptFile } from './files.ts';
import type { DocFiles, Read } from './index.ts';
import type { DocFault } from './limits.ts';
import type { Ask } from './parse.ts';
import { type Answered, type ParserProcess, Unread } from './parser-process.ts';
import type { ReadArgs } from './text.ts';

export type SheetAsk = Extract<Ask, { op: 'describe' | 'sample' | 'query' | 'find' }>;
/** What a file answered, or why it did not, with where it comes from and the labels that this gives it. */
export type Answer = { known: Known } & ({ answer: JsonObject } | { fault: DocFault });

/** Tables of workbooks and CSV files, worked out by code (L45). */
export interface Workbooks {
  ask(path: string, ask: SheetAsk, ctx: ToolContext): Promise<Answer>;
}
/** The text of Word files, decks and PDF files (L45). */
export interface DocText {
  read(path: string, o: ReadArgs, ctx: ToolContext): Promise<Answer>;
}

export interface ReaderParts {
  files: () => FileParts;
  store: () => Store;
  parser: ParserProcess;
  references: DocFiles;
  /** Makes something after this, for which nobody waits. */
  later: (job: (signal: AbortSignal) => Promise<void>) => void;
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

  async #answer(path: string, ask: Ask, ctx: ToolContext): Promise<Answer> {
    const file = await docFile(this.#p.files(), path, ctx);
    const { signal } = ctx;
    // The whole workbook is worked out for a map anyway. The text of a document is read after the answer.
    const withEntries = ask.op === 'describe';
    try {
      const got = await this.#p.parser.ask(file, { ask, withEntries, isUrgent: true, signal });
      const known = file.knownOf(got.tag);
      const made = this.#note(file, got, known, ctx.space);
      if (ask.op === 'read' && made?.wantsEntries === true)
        this.#p.later((s) => this.#index(file, ctx.space, s));
      return { known, answer: got.answer };
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      return { known: e.tag === '' ? NOTHING : file.knownOf(e.tag), fault: e.fault };
    }
  }

  /** Reads a file once for the search alone. */
  async #index(file: DocFile, space: string, signal: AbortSignal): Promise<void> {
    const got = await this.#p.parser.ask(file, {
      ...{ ask: { op: 'index' }, withEntries: true, isUrgent: false, signal },
    });
    this.#note(file, got, file.knownOf(got.tag), space);
  }

  #note(file: DocFile, got: Answered, known: Known, space: string): { wantsEntries: boolean } | null {
    const { references } = this.#p;
    const reference = file.reference(got.tag);
    if (reference === null) return null;
    const labels = unionLabels(known.labels, { ...NONE, untrusted: known.origin === 'untrusted' });
    const { tag, kind } = got;
    const read: Read = { reference, space, name: file.name, kind, tag, labels };
    const noted = references.note(read);
    if (noted.wantsEntries && got.entries !== undefined) references.give(noted.id, read, got.entries);
    return noted;
  }

  /** A file has come with a message of the owner: its entries are made without a word of a model (rule 13). */
  arrived(o: Pick<ToolContext, 'space' | 'threadId' | 'blobs'> & { digest: string; name: string }): void {
    const file = keptFile(this.#p, o.digest, o, o.name);
    const reference = file.reference(o.digest);
    if (reference === null || !this.#p.references.lacks(o.space, reference, o.digest)) return;
    this.#p.later((signal) => this.#index(file, o.space, signal));
  }
}
