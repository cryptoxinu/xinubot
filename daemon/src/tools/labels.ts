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

/**
 * Among the sources: a number of the owner's from Apple Health, or anything that was made with one (R-642). Not `health`: so
 * a view calls how the parts of the installation do, and any model may read that.
 */
export const HEALTH = 'health_days';
export const holdsHealth = (l: Pick<Labels, 'privateSources'>): boolean => l.privateSources.includes(HEALTH);
/** Of a context in which one line stands in the place of every part that held such a number. */
export function withoutHealth(l: Labels): Labels {
  if (!holdsHealth(l)) return l;
  const privateSources = l.privateSources.filter((s) => s !== HEALTH);
  return { ...l, privateSources, private: l.private && privateSources.length > 0 };
}
/** Among the sources: what was found around the place that the owner's phone gave (R-589). */
export const OWNER_PLACE = 'owner_place';
/** What a later request reads in the place of such a part. */
export const HEALTH_STOOD =
  '(A health answer stood here. Only a model on the host of the owner may read it.)';
/** In SQL: whether a run had such a number before it. A trigger keeps the table by the labels of the steps. */
export const HEALTH_RUN = (runId: string): string => `${runId} IN (SELECT run_id FROM health_runs)`;
/** What a run has said holds this too, also when its thread has let go of the label. */
export const ofHealthRun = (r: Pick<Tx, 'prepare'>, runId: string): Labels =>
  r.prepare(`SELECT 1 AS n WHERE ${HEALTH_RUN('?')}`).get([runId]) === undefined
    ? NONE
    : { ...NONE, private: true, privateSources: [HEALTH] };
/**
 * Whether a session has such a number from a run before this one of the owner's, which has none itself. Then a model that
 * may not read it goes on in another session, with one line in the place of each.
 */
export function holdsEarlierHealth(
  r: Pick<Tx, 'prepare'>,
  run: { id: string; source: string; parentId?: string | undefined },
  sessionId: string,
): boolean {
  if (run.source !== 'owner' || run.parentId !== undefined) return false;
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM sessions x WHERE x.id = ?1 AND NOT ${HEALTH_RUN('?2')} AND (
           EXISTS (SELECT 1 FROM json_each(x.labels, '$.privateSources') WHERE value = '${HEALTH}')
           OR EXISTS (SELECT 1 FROM steps s WHERE s.session_id = x.id AND ${HEALTH_RUN('s.run_id')}))`,
      )
      .get([sessionId, run.id]) !== undefined
  );
}
/** In SQL, of a message: what such a run said or was asked by a program. The words of the owner themselves are none. */
export const SAID_HEALTH = (m: string): string =>
  `(ifnull(${HEALTH_RUN(`${m}.run_id`)}, 0) AND NOT (${m}.role = 'owner' AND ${m}.source = 'owner'))`;

/**
 * The label stays with its parts and does not close the talk: when a new message of the owner's begins a run, the thread
 * lets go of it. Whatever that run is given of the parts brings it back, and for a cloud model one line stands in their place.
 */
export function letGoOfHealth(
  t: Pick<Tx, 'prepare'>,
  run: { id: string; threadId: string; source: string; parentId?: string | undefined },
): void {
  if (run.source !== 'owner' || run.parentId !== undefined) return;
  const row = t
    .prepare(
      `SELECT labels, taint_sources FROM threads x WHERE id = ?1
         AND EXISTS (SELECT 1 FROM json_each(x.labels, '$.privateSources') WHERE value = '${HEALTH}')
         AND EXISTS (SELECT 1 FROM runs k JOIN health_runs h ON h.run_id = k.id WHERE k.thread_id = x.id AND k.id <> ?2)
         AND NOT EXISTS (SELECT 1 FROM health_runs WHERE run_id = ?2)`,
    )
    .get([run.threadId, run.id]);
  if (row === undefined) return;
  const labels = withoutHealth(JSON.parse(String(row['labels'])) as Labels);
  const kept = new Set(partsOf(labels));
  const sources = (JSON.parse(String(row['taint_sources'])) as Source[]).filter((s) => kept.has(s.label));
  t.prepare('UPDATE threads SET labels = ?, taint_sources = ? WHERE id = ?').run([
    JSON.stringify(labels),
    JSON.stringify(sources satisfies Json[]),
    run.threadId,
  ]);
}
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
    const { sources } = this.#row(t, threadId);
    const kept = new Set(partsOf(carried));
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
