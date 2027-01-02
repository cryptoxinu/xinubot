import { randomUUID } from 'node:crypto';
import { Lost } from '../../connections/files/line.ts';
import type { CloudAccount, CloudFile, CloudFiles } from '../../connections/files/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { DocumentEditor } from '../editor.ts';
import type { CellChange } from '../edits.ts';
import type { NewFile } from '../make/spec.ts';
import type { ParserProcess } from '../parser-process.ts';
import { contentOf } from './source.ts';
import type { Looked, Watched } from './steps.ts';
import { checkSteps } from './trusted.ts';
import { untilWritten } from './waiting.ts';
import type { OnlineAnswer, OnlineAsk } from './work.ts';

export interface ProofParts {
  cloud: () => CloudFiles | null;
  documents: Pick<DocumentEditor, 'build'>;
  parser: ParserProcess;
  clock: Clock;
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET = 'Check';
/** Nothing of the owner is in it. */
const BOOK: NewFile = {
  kind: 'xlsx',
  sheets: [
    {
      name: SHEET,
      columns: [
        { name: 'Name', type: 'text' },
        { name: 'Pieces', type: 'number' },
        { name: 'Price', type: 'number', decimals: 2 },
        { name: 'Day', type: 'date' },
        { name: 'Paid', type: 'bool' },
        { name: 'Amount', type: 'number', decimals: 2 },
      ],
      rows: [
        ['first', { n: '3' }, { n: '2.5' }, { date: '2026-01-31' }, true, { formula: '=B2*C2' }],
        ['second', { n: '1' }, { n: '0.1' }, { date: '2026-02-28' }, false, { formula: '=B3*C3' }],
        ['third', { n: '2' }, { n: '12' }, { date: '2026-03-31' }, true, { formula: '=B4*C4' }],
      ],
    },
  ],
};
/**
 * Every kind of step, each with what a service could get wrong: a text that looks like a formula, a day or a number,
 * a cell beside one that is changed, rows of a table, rows that move others, and an order.
 */
const EDITS: readonly CellChange[][] = [
  [
    {
      ...{ op: 'set', sheet: SHEET },
      cells: [
        { ref: 'A2', value: '=1+1' },
        { ref: 'A4', value: "'third" },
        { ref: 'B3', value: { n: '1234567.125' } },
        { ref: 'D2', value: { date: '2027-12-24' } },
        { ref: 'E3', value: true },
        { ref: 'C4', value: null },
      ],
    },
  ],
  [{ op: 'set', sheet: SHEET, cells: [{ ref: 'A3', value: 'March 4' }] }],
  [
    {
      ...{ op: 'append', table: 'Table1' },
      rows: [
        {
          Name: 'fourth',
          Pieces: { n: '4' },
          Price: { n: '1.25' },
          Day: { date: '2026-04-30' },
          Paid: false,
        },
        { Name: '1-2', Pieces: { n: '5' }, Price: { n: '7' }, Paid: true },
      ],
    },
  ],
  [{ op: 'structure', kind: 'insert_rows', sheet: SHEET, at: '3:4' }],
  [{ op: 'structure', kind: 'delete_rows', sheet: SHEET, at: '3:4' }],
  [{ op: 'arrange', table: 'Table1', sort: [{ field: 'Pieces', dir: 'desc' }] }],
  [
    {
      ...{ op: 'arrange', table: 'Table1' },
      remove: [{ field: 'Name', op: 'eq', value: 'fourth' }],
      sort: [{ field: 'Pieces', dir: 'asc' }],
    },
  ],
];

/**
 * Finds out whether Excel for the web changes the workbooks of an account as it is told (`online.graph_batch`, rule 33).
 * It is asked of a small workbook of ours, in the folder that the service keeps for Xinu Bot, by the same code that will
 * change those of the owner. The workbook goes away afterwards.
 */
export class ExcelProof {
  readonly #p: ProofParts;
  readonly #under = new Set<string>();
  constructor(p: ProofParts) {
    this.#p = p;
  }

  async find(account: CloudAccount, signal: AbortSignal): Promise<void> {
    const cloud = this.#p.cloud();
    if (cloud === null || this.#under.has(account.id) || cloud.proofOf(account) !== 'none') return;
    this.#under.add(account.id);
    try {
      const { bytes } = await this.#p.documents.build(BOOK, { isUntrusted: false, signal });
      const name = `Xinu Bot check ${randomUUID().slice(0, 8)}, can be deleted.xlsx`;
      const file = await cloud.makeOwn(account, { name, mediaType: XLSX, bytes, signal });
      try {
        const holds = await this.#holds(cloud, account, file, signal);
        cloud.noteProof(account, holds ? 'holds' : 'fails');
      } finally {
        await cloud.removeOwn(account, name, signal);
      }
    } finally {
      this.#under.delete(account.id);
    }
  }

  /** Throws when the service could not be asked, which says nothing of how it changes a workbook. */
  async #holds(
    cloud: CloudFiles,
    account: CloudAccount,
    file: CloudFile,
    signal: AbortSignal,
  ): Promise<boolean> {
    for (const changes of EDITS) {
      const watched = await this.#edit(cloud, account, file, changes, signal);
      if (watched === null) return false;
      const now = await untilWritten(
        this.#p.clock,
        signal,
        () => this.#look(cloud, account, file, watched, signal),
        (all) => all.every((l) => l.state === 'after'),
      );
      if (now === null) throw new Error('the workbook could not be read again');
      if (now.some((l) => l.state !== 'after')) return false;
    }
    return true;
  }
  async #edit(
    cloud: CloudFiles,
    account: CloudAccount,
    file: CloudFile,
    changes: CellChange[],
    signal: AbortSignal,
  ): Promise<Watched[] | null> {
    const ask = { do: 'plan', changes } as const;
    const got = await this.#ask(cloud, account, file, ask, signal);
    if (!('plan' in got)) throw new Error('no plan came of an edit of our own workbook');
    const { steps, book, watched } = got.plan;
    if (book === undefined) throw new Error('nobody knows on which rows the edit was planned');
    checkSteps(got.plan, ask, { isSame: true, isExcel: true });
    try {
      await cloud.change(account, file, {
        ...{ steps, book, signal, mayGo: () => undefined },
      });
    } catch (e) {
      if (!(e instanceof XinuError) || signal.aborted) throw e;
      // A lost answer, or a part that was not taken: the look says which.
      if (!(e instanceof Lost)) return NOES.has(e.code) ? null : raise(e);
    }
    return watched;
  }
  async #look(
    cloud: CloudFiles,
    account: CloudAccount,
    file: CloudFile,
    watched: Watched[],
    signal: AbortSignal,
  ): Promise<Looked[]> {
    const got = await this.#ask(cloud, account, file, { do: 'look', watched }, signal);
    return 'looked' in got ? got.looked : raise(new Error('nobody has looked at the workbook'));
  }
  async #ask(
    cloud: CloudFiles,
    account: CloudAccount,
    { fileId }: CloudFile,
    ask: OnlineAsk,
    signal: AbortSignal,
  ): Promise<OnlineAnswer> {
    const now = await cloud.meta(account, fileId, signal);
    const input = await contentOf(cloud, { ...account, label: '' }, now, { signal });
    const { answer } = await this.#p.parser.work({ input }, { work: { is: 'online', ask }, signal });
    return answer as unknown as OnlineAnswer;
  }
}
/** What the service says when it does not do what it was told, or holds something else than its file. */
const NOES: ReadonlySet<string> = new Set(['unsupported', 'conflict', 'policy_blocked']);
const raise = (e: Error): never => {
  throw e;
};
