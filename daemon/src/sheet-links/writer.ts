import { join } from 'node:path';
import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';
import { sourceRef } from '../connections/registry.ts';
import type { OneCell, SetCells } from '../documents/edits.ts';
import type { DocumentWork } from '../documents/module.ts';
import { placeText } from '../documents/refs.ts';
import { noteBehind } from '../engine/behind.ts';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import type { PolicyEngine } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { onlineFacts } from '../tools/files/online-writes.ts';
import { writeFacts } from '../tools/files/document-writes.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import { NeverBegun } from '../tools/limits.ts';
import type { ActionFacts, BotCards, ToolContext } from '../tools/types.ts';
import { type Link, isOnline } from './link.ts';

FAULT: defineFaultPoints('L94', ['sheet_noted', 'sheet_written']);

/** What became of the cells. `later`: nothing was changed, and nothing is wrong with them. */
export type Written =
  | {
      is: 'done';
      run: string;
      editId: string;
      isPart: boolean;
      /** Whether this cell is known to hold what was written. */
      isThere: (cell: OneCell) => boolean;
      refused: Refused[];
    }
  /** `run`: null when none was made. `isCell`: it is this one value that the file does not take. */
  | { is: 'refused'; run: string | null; why: ErrorCode; says: string; isCell: boolean }
  | { is: 'later'; run: string | null };
/** A value that the file does not take, and why. */
export interface Refused {
  cell: OneCell;
  says: string;
}
export interface CellsOf {
  link: Pick<Link, 'space' | 'file'>;
  /** The chat in which the owner has asked for it. The edit, and its Undo, are shown there. */
  threadId: string;
  /** Of the version that the cells were found in. In any other one nothing is changed. */
  tag: string;
  cells: readonly OneCell[];
  /** The rows that the values are from, and the runs that gave them these. */
  records: readonly string[];
  runs: readonly string[];
  /**
   * In the transaction that names the run, before anything goes out in its name. False: it is not to be written any more.
   */
  begins: (t: Tx, run: string) => boolean;
  signal: AbortSignal;
}
export interface SheetWritesParts {
  store: () => Store;
  clock: Clock;
  newId: NewId;
  blobs: () => BlobStore;
  policy: () => Pick<PolicyEngine, 'evaluate'>;
  files: () => FileParts;
  /** Null while the part that changes files is off. */
  work: () => Promise<Pick<DocumentWork, 'editor' | 'online'> | null>;
}

/** Nothing more comes of these until somebody does something about them. */
const FOR_GOOD: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['unsupported', 'needs_app', 'policy_blocked', 'invalid_argument', 'too_large', 'not_found'] as const),
  'outcome_unknown',
]);
/**
 * These pass: the file is open in an app or was saved this moment, the service is busy, or the account has its own card.
 * With any other error the step has failed, and the owner hears of it when that does not end.
 */
const PASSES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['conflict', 'timeout', 'paused', 'needs_sign_in']);
/** What the file can have against one value. Without that cell the others may go in. */
const OF_CELL: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['unsupported', 'needs_app', 'invalid_argument', 'too_large'] as const),
]);
/** So often it is planned which cells of one edit a file takes. */
const MOST_PLANS = 40;
const noCard = (): never => {
  throw new XinuError('unsupported', 'code that writes into a sheet makes no card');
};
const NO_CARDS: BotCards = { create: noCard, update: noCard };

/**
 * Puts values into the cells of a sheet that a tracker follows (rule 12). It goes the way that every edit of a bot goes: the
 * editor plans it, the policy judges it, the version before is kept, and Undo takes it back. No model has a part in it, and
 * what is blocked is not done. That the tracker writes into its sheet at all was ordered by the owner.
 */
export class SheetWrites {
  readonly #p: SheetWritesParts;
  /** By its chat, a run in whose name nothing was changed. The next try takes it. */
  readonly #unused = new Map<string, string>();
  constructor(p: SheetWritesParts) {
    this.#p = p;
  }

  async write(w: CellsOf): Promise<Written> {
    const work = await this.#p.work();
    if (work === null || w.signal.aborted) return { is: 'later', run: null };
    const run = this.#runIn(w);
    if (run === null)
      return {
        ...{ is: 'refused', run: null, why: 'not_found', isCell: false },
        says: 'the chat in which you asked for it is gone',
      };
    if (run === 'over') return { is: 'later', run: null };
    const { id } = run;
    try {
      const { ask, refused } = await this.#asked(work, w, run);
      FAULT: await faultAt('sheet_noted');
      const { editId, isPart, there } = await ask.run();
      this.#unused.delete(w.threadId);
      const isThere = ({ sheet, ref }: OneCell): boolean =>
        there === 'all' || there.has(placeText(sheet, ref));
      return { is: 'done', run: id, editId, isPart, isThere, refused };
    } catch (e) {
      if (e instanceof NeverBegun) return { is: 'later', run: id };
      if (!(e instanceof XinuError)) throw e;
      // It went out, and nobody can say what came of it.
      if (e.code === 'outcome_unknown') this.#unused.delete(w.threadId);
      // A file on this Mac answers at once, or something is wrong.
      const passes = PASSES.has(e.code) && (e.code !== 'timeout' || isOnline(w.link.file));
      if (passes || w.signal.aborted) return { is: 'later', run: id };
      if (!FOR_GOOD.has(e.code)) throw e;
      return {
        ...{ is: 'refused', run: id, why: e.code, says: e.message },
        isCell: w.cells.length === 1 && OF_CELL.has(e.code),
      };
    }
  }

  /** The edit with all cells that the file takes, planned and judged, and those that it does not. */
  async #asked(
    work: Pick<DocumentWork, 'editor' | 'online'>,
    w: CellsOf,
    run: { id: string; bot: string },
  ): Promise<{ ask: Planned; refused: Refused[] }> {
    let plans = 0;
    const plan = (cells: readonly OneCell[]): Promise<Planned> => {
      plans++;
      return this.#plan(work, { ...w, cells }, run);
    };
    try {
      return { ask: await plan(w.cells), refused: [] };
    } catch (e) {
      if (!(e instanceof XinuError) || !OF_CELL.has(e.code) || w.cells.length < 2) throw e;
      const refused: Refused[] = [];
      // Halves of halves, so that one value among hundreds is found with a few plans.
      const fits = async (cells: readonly OneCell[]): Promise<OneCell[]> => {
        if (plans > MOST_PLANS) throw e;
        try {
          await plan(cells);
          return [...cells];
        } catch (one) {
          if (!(one instanceof XinuError) || !OF_CELL.has(one.code)) throw one;
          const [first] = cells;
          if (cells.length === 1 && first !== undefined) {
            refused.push({ cell: first, says: one.message });
            return [];
          }
          const half = Math.ceil(cells.length / 2);
          return [...(await fits(cells.slice(0, half))), ...(await fits(cells.slice(half)))];
        }
      };
      const half = Math.ceil(w.cells.length / 2);
      const good = [...(await fits(w.cells.slice(0, half))), ...(await fits(w.cells.slice(half)))];
      // It is the file that takes nothing, and no value.
      if (good.length === 0) throw e;
      return { ask: await plan(good), refused };
    }
  }

  async #plan(
    { editor, online }: Pick<DocumentWork, 'editor' | 'online'>,
    { link: { file, space }, tag, cells, records, signal, threadId }: CellsOf,
    run: { id: string; bot: string },
  ): Promise<Planned> {
    const { clock, store, newId } = this.#p;
    const ctx: ToolContext = {
      ...{ runId: run.id, stepId: newId('stp'), bot: run.bot, threadId, space, attended: false },
      ...{ signal, stopping: signal, clock, cards: NO_CARDS, blobs: this.#p.blobs() },
      progress: () => undefined,
      commit: (fn) => store().tx(fn),
    };
    const [baseTag, changes] = [tag, bySheet(cells)];
    if (isOnline(file)) {
      const labels = labelsOf(space, sourceRef(file.account, file.fileId));
      const given = { account: file.account, fileId: file.fileId };
      const ask = { op: 'online', given, baseTag, changes, byCode: { labels, records } } as const;
      const facts = await onlineFacts(online, ask, ctx);
      if (facts.target['newName'] !== undefined)
        throw new XinuError('unsupported', 'this file cannot be changed where it is');
      return {
        run: async () => {
          const approved = await this.#allowed(facts, ctx, labels);
          const { answer, isPart, there } = await online.run(ask, { ...ctx, approved });
          return { editId: editIn(answer), isPart: isPart === true, there: new Set(there) };
        },
      };
    }
    const folder = this.#p
      .files()
      .folders.list(space)
      .find((f) => f.id === file.folderId);
    if (folder === undefined) throw new NeverBegun(null);
    const labels = labelsOf(space, `folder:${file.folderId}`);
    const path = join(folder.path, file.relPath);
    const byCode = { labels, records };
    const ask = { op: 'cells', path, baseTag, changes, isCopy: false, byCode } as const;
    const facts = await writeFacts({ files: this.#p.files(), editor }, ask, ctx);
    return {
      run: async () => {
        const approved = await this.#allowed(facts, ctx, labels);
        const { answer } = await editor.run(ask, { ...ctx, approved });
        return { editId: editIn(answer), isPart: false, there: 'all' };
      },
    };
  }

  /** The owner has said that this tracker writes into this sheet, which is their yes to each value of it. */
  async #allowed(
    facts: ActionFacts,
    { runId, stepId }: ToolContext,
    labels: Labels,
  ): Promise<NonNullable<ToolContext['approved']>> {
    const how = {
      runId,
      stepId,
      tool: 'sheet',
      operation: 'edit',
      effect: 'external_effect',
      labels,
    } as const;
    const { answer } = await this.#p.policy().evaluate({ ...facts, ...how });
    if (answer === 'block') throw new XinuError('policy_blocked', 'a rule of yours closes this sheet');
    return { target: facts.target, payload: facts.payload };
  }

  /**
   * What is kept of an edit belongs to a run. This one never worked: code did it, and it is over as it is made. So it says
   * of no origin, and nothing goes by it. Whose work it carries is noted beside it, so that no trigger starts itself.
   */
  #runIn({ threadId, runs, begins }: CellsOf): { id: string; bot: string } | 'over' | null {
    const { store, clock, newId } = this.#p;
    return store().tx((t) => {
      const thread = t
        .prepare('SELECT bot FROM threads WHERE id = ? AND archived_at IS NULL')
        .get([threadId]);
      if (thread === undefined) return null;
      const bot = String(thread['bot']);
      const begun = (id: string): { id: string; bot: string } | 'over' => {
        noteBehind(t, id, runs, clock.now());
        return begins(t, id) ? { id, bot } : 'over';
      };
      const old = this.#unused.get(threadId);
      if (old !== undefined && t.prepare('SELECT 1 AS n FROM runs WHERE id = ?').get([old]) !== undefined)
        return begun(old);
      const id = newId('run');
      t.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at, ended_at)
         SELECT ?1, ?1, id, bot, space, 'automation', 'ask', 0, 'succeeded', '', 'native', 0, 0, 0, ?2, ?2
         FROM threads WHERE id = ?3`,
      ).run([id, clock.now(), threadId]);
      this.#unused.set(threadId, id);
      return begun(id);
    });
  }
}

/** An edit that the file takes. `there`: the cells that are known to hold what was written. */
interface Planned {
  run(): Promise<{ editId: string; isPart: boolean; there: 'all' | ReadonlySet<string> }>;
}
function editIn({ editId }: JsonObject): string {
  if (typeof editId !== 'string') throw new Error('an edit that was made has no id');
  return editId;
}
const labelsOf = (space: string, source: string): Labels => ({
  ...{ ...NONE, private: true, untrusted: true, ownFiles: true, spaces: [space] },
  privateSources: [source],
});
function bySheet(cells: readonly OneCell[]): SetCells[] {
  const sheets = new Map<string, SetCells['cells']>();
  for (const { sheet, ref, value } of cells)
    sheets.set(sheet, [...(sheets.get(sheet) ?? []), { ref, value }]);
  return [...sheets].map(([sheet, all]) => ({ op: 'set', sheet, cells: all }));
}
