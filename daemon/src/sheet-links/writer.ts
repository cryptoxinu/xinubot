import { join } from 'node:path';
import type { ErrorCode, JsonObject, Labels } from '@xinu/proto';
import { sourceRef } from '../connections/registry.ts';
import type { OneCell, SetCells } from '../documents/edits.ts';
import type { DocumentWork } from '../documents/module.ts';
import { writeOrigin } from '../engine/origin.ts';
import { XinuError } from '../errors.ts';
import type { NewId } from '../ids.ts';
import type { PolicyEngine } from '../policy/types.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { onlineFacts } from '../tools/files/online-writes.ts';
import { writeFacts } from '../tools/files/document-writes.ts';
import type { FileParts } from '../tools/files/parts.ts';
import { NONE } from '../tools/labels.ts';
import { NeverBegun } from '../tools/limits.ts';
import type { ActionFacts, BotCards, ToolContext } from '../tools/types.ts';
import { type Link, isOnline } from './link.ts';

/** What became of the cells. `later`: nothing was changed, and nothing is wrong with them. */
export type Written =
  | { is: 'done'; editId: string; isPart: boolean }
  | { is: 'refused'; why: ErrorCode; says: string }
  | { is: 'later' };
export interface CellsOf {
  link: Pick<Link, 'space' | 'file'>;
  /** The chat in which the owner has asked for it. The edit, and its Undo, are shown there. */
  threadId: string;
  /** Of the version that the cells were found in. In any other one nothing is changed. */
  tag: string;
  cells: readonly OneCell[];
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

/** Nothing more comes of these until somebody does something about them. After any other error it is tried again. */
const FOR_GOOD: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['unsupported', 'policy_blocked', 'invalid_argument', 'too_large', 'not_found'] as const),
  'outcome_unknown',
]);
const noCard = (): never => {
  throw new XinuError('unsupported', 'code that writes into a sheet makes no card');
};
const NO_CARDS: BotCards = { create: noCard, update: noCard };

/**
 * Puts values into the cells of a sheet that a tracker follows (rule 12). It goes the way that every edit of a bot goes: the
 * editor plans it, the policy judges it, the version before is kept, and Undo takes it back. No model has a part in it, and
 * what would need a yes of the owner is not done.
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
    if (work === null || w.signal.aborted) return { is: 'later' };
    const run = this.#runIn(w.threadId);
    if (run === null)
      return { is: 'refused', why: 'not_found', says: 'the chat in which you asked for it is gone' };
    try {
      const done = await this.#edit(work, w, run);
      if (done.is === 'done') this.#unused.delete(w.threadId);
      return done;
    } catch (e) {
      if (e instanceof NeverBegun) return { is: 'later' };
      if (!(e instanceof XinuError)) throw e;
      // It went out, and nobody can say what came of it.
      if (e.code === 'outcome_unknown') this.#unused.delete(w.threadId);
      return FOR_GOOD.has(e.code) ? { is: 'refused', why: e.code, says: e.message } : { is: 'later' };
    }
  }

  async #edit(
    { editor, online }: Pick<DocumentWork, 'editor' | 'online'>,
    { link: { file, space }, tag, cells, signal, threadId }: CellsOf,
    run: { id: string; bot: string },
  ): Promise<Written> {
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
      const ask = { op: 'online', given, baseTag, changes, byCode: { labels } } as const;
      const facts = await onlineFacts(online, ask, ctx);
      if (facts.target['newName'] !== undefined)
        throw new XinuError('unsupported', 'this file cannot be changed where it is');
      const approved = await this.#allowed(facts, ctx, labels);
      const { answer, isPart } = await online.run(ask, { ...ctx, approved });
      return { is: 'done', editId: editIn(answer), isPart: isPart === true };
    }
    const folder = this.#p
      .files()
      .folders.list(space)
      .find((f) => f.id === file.folderId);
    if (folder === undefined) return { is: 'later' };
    const labels = labelsOf(space, `folder:${file.folderId}`);
    const path = join(folder.path, file.relPath);
    const ask = { op: 'cells', path, baseTag, changes, isCopy: false, byCode: { labels } } as const;
    const facts = await writeFacts({ files: this.#p.files(), editor }, ask, ctx);
    const approved = await this.#allowed(facts, ctx, labels);
    const { answer } = await editor.run(ask, { ...ctx, approved });
    return { is: 'done', editId: editIn(answer), isPart: false };
  }

  /** Nobody is there to be asked, so only what is free is done. */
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
    if (answer !== 'allow')
      throw new XinuError('policy_blocked', 'a change of this sheet needs your yes each time');
    return { target: facts.target, payload: facts.payload };
  }

  /** What is kept of an edit belongs to a run. This one never worked: code did it, and it is over. */
  #runIn(threadId: string): { id: string; bot: string } | null {
    const { store, clock, newId } = this.#p;
    return store().tx((t) => {
      const thread = t
        .prepare('SELECT bot FROM threads WHERE id = ? AND archived_at IS NULL')
        .get([threadId]);
      if (thread === undefined) return null;
      const bot = String(thread['bot']);
      const old = this.#unused.get(threadId);
      if (old !== undefined && t.prepare('SELECT 1 AS n FROM runs WHERE id = ?').get([old]) !== undefined)
        return { id: old, bot };
      const id = newId('run');
      t.prepare(
        `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
           spent_micro, generation, created_at, ended_at)
         SELECT ?1, ?1, id, bot, space, 'automation', 'ask', 0, 'succeeded', '', 'native', 0, 0, 0, ?2, ?2
         FROM threads WHERE id = ?3`,
      ).run([id, clock.now(), threadId]);
      writeOrigin(t, id, 'owner_event');
      this.#unused.set(threadId, id);
      return { id, bot };
    });
  }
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
