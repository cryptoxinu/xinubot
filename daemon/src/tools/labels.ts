import type { Json, Labels } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import type { LabelStore, Operation, ToolResult } from './types.ts';

export const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/**
 * The labels of one result (rule 21): what the operation declares, what the result states, and `untrusted` for text of
 * that origin. A tool can add to its declaration and never take from it. What states nothing gets both flags.
 */
export function resultLabels(
  o: Pick<Operation, 'labels'>,
  r: Pick<ToolResult, 'labels' | 'origin'>,
  tool: string,
): Labels {
  const unknown =
    (r.origin as string | undefined) === undefined || (o.labels === 'per_result' && r.labels === undefined);
  const declared = o.labels === 'per_result' ? { readsPrivate: false, returnsUntrusted: false } : o.labels;
  // What the tool found of its text is said of the same text that it declares.
  const isOwn = !unknown && r.labels?.untrusted === true && r.labels.ownFiles === true;
  const l = unionLabels(r.labels ?? NONE, {
    ...NONE,
    private: unknown || declared.readsPrivate,
    untrusted: unknown || declared.returnsUntrusted || r.origin === 'untrusted',
    ...(isOwn ? { ownFiles: true } : {}),
  });
  // Private content of no named source must not pass for the owner's own record (R-023).
  return l.private && l.privateSources.length === 0 ? { ...l, privateSources: [`tool:${tool}`] } : l;
}

/** Among the sources: the step that brought text from outside, and not only from the owner's own folders. */
export const OUTSIDE = 'outside';
/** Whether any of it was written elsewhere, as far as acts on files in the owner's opened folders go (R-535). */
export const isFromOutside = (l: Labels): boolean => l.untrusted && l.ownFiles !== true;

/** What brought the note about a computer that the owner has given back (`add`). */
export const GIVEN_BACK = 'computer';

type Source = { stepId: string; tool: string; label: string };

const partsOf = (l: Labels): string[] => [
  ...(l.private ? ['private'] : []),
  ...(l.untrusted ? ['untrusted'] : []),
  ...(isFromOutside(l) ? [OUTSIDE] : []),
  ...l.spaces.map((s) => `space:${s}`),
  ...l.privateSources.map((s) => `source:${s}`),
];

export class ThreadLabels implements LabelStore {
  readonly #store: () => Store;

  constructor(store: () => Store) {
    this.#store = store;
  }

  add(t: Tx, threadId: string, l: Labels, stepId: string, by?: string): void {
    const { labels, sources } = this.#row(t, threadId);
    const there = new Set(partsOf(labels));
    const fresh = partsOf(l).filter((p) => !there.has(p));
    const brought = by !== undefined && isFromOutside(l) ? [{ stepId, tool: by, label: OUTSIDE }] : [];
    if (fresh.length === 0 && brought.length === 0) return;
    const step = t.prepare('SELECT tool FROM steps WHERE id = ?').get([stepId]);
    const tool = typeof step?.['tool'] === 'string' ? step['tool'] : '';
    this.#write(t, threadId, unionLabels(labels, l), [
      ...sources,
      ...fresh.map((label) => ({ stepId, tool, label })),
      ...brought,
    ]);
  }

  read(threadId: string): { labels: Labels; sources: Source[] } {
    return this.#store().readTx((r) => this.#row(r, threadId));
  }

  startSession(t: Tx, threadId: string, carried: Labels): void {
    const kept = new Set(partsOf(carried));
    const { sources } = this.#row(t, threadId);
    this.#write(
      t,
      threadId,
      carried,
      sources.filter((s) => kept.has(s.label)),
    );
  }

  inherit(t: Tx, threadId: string, from: string): void {
    const [mine, above] = [this.#row(t, threadId), this.#row(t, from)];
    const there = new Set(partsOf(mine.labels));
    const sources = above.sources.filter((s) => !there.has(s.label));
    this.#write(t, threadId, unionLabels(mine.labels, above.labels), [...mine.sources, ...sources]);
  }

  #row(r: Pick<Tx, 'prepare'>, threadId: string): { labels: Labels; sources: Source[] } {
    const row = r.prepare('SELECT labels, taint_sources FROM threads WHERE id = ?').get([threadId]);
    if (row === undefined) throw new XinuError('not_found', 'no such thread');
    return {
      labels: JSON.parse(String(row['labels'])) as Labels,
      sources: JSON.parse(String(row['taint_sources'])) as Source[],
    };
  }

  #write(t: Tx, threadId: string, labels: Labels, sources: Source[]): void {
    t.prepare('UPDATE threads SET labels = ?, taint_sources = ? WHERE id = ?').run([
      JSON.stringify(labels),
      JSON.stringify(sources satisfies Json[]),
      threadId,
    ]);
  }
}
