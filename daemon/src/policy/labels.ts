import type { Labels } from '@xinu/proto';
import { type Reader, findRun, readRun } from '../engine/rows.ts';
import { requireLabels, unionLabels } from '../store/tx.ts';
import type { LabelStore } from './types.ts';

type Sources = ReturnType<LabelStore['read']>['sources'];

/** Stands in `privateSources` for private content of which nobody said where it came from. No destination has this name. */
export const UNNAMED_SOURCE = 'a source that nobody named';

/** The union, in which content without a source stays visible beside content that has one (SEC-024). */
export function joinLabels(...all: readonly Labels[]): Labels {
  return all
    .map(requireLabels)
    .map((l) => (l.private && l.privateSources.length === 0 ? { ...l, privateSources: [UNNAMED_SOURCE] } : l))
    .reduce(unionLabels, { spaces: [], private: false, untrusted: false, privateSources: [] });
}

/**
 * What the thread of this run has read, and that of every run above it: a parent's words reach its child, whatever the
 * child was told of their labels. Too much costs one question, too little costs the content.
 */
export function labelsAround(
  r: Reader,
  store: Pick<LabelStore, 'read'>,
  runId: string,
): { labels: Labels; sources: Sources } {
  const read = new Map<string, ReturnType<LabelStore['read']>>();
  for (let run = readRun(r, runId); ;) {
    if (!read.has(run.threadId)) read.set(run.threadId, store.read(run.threadId));
    const parent = run.parentId === undefined ? null : findRun(r, run.parentId);
    if (parent === null) break;
    run = parent;
  }
  const all = [...read.values()];
  return { labels: joinLabels(...all.map((x) => x.labels)), sources: all.flatMap((x) => x.sources) };
}
