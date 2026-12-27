import type { Reader } from '../engine/rows.ts';
import { atRest } from '../trackers/at-rest.ts';
import { collectionsIn } from '../trackers/rows.ts';
import type { Collection, Template, Values } from '../trackers/types.ts';
import { same } from '../trackers/values.ts';
import { readingFor } from './entry.ts';
import { mayBeEntry, readBy, readings } from './patterns.ts';

/** A tracker of which a sentence is a row, and that row. */
export interface Fit {
  c: Collection;
  values: Values;
}
export interface Sentence {
  words: string;
  space: string;
  /** When it was said. */
  at: number;
  templates: readonly Template[];
}

/**
 * The trackers of a space for which the whole sentence is an entry (rule 55), also those that ship and begin with their first
 * row. Null when one of them reads it in two ways: then no code can tell what was meant.
 */
export function fitting(r: Reader, w: Sentence): Fit[] | null {
  if (!mayBeEntry(w.words)) return [];
  const resting = atRest(r, w.space);
  const out: Fit[] = [];
  for (const c of trackersOf(r, w)) {
    if (resting.has(c.slug)) continue;
    const values = rowIn(r, c, w);
    if (values === null) return null;
    if (values !== undefined) out.push({ c, values });
  }
  return out;
}
/**
 * The row in the one tracker that the owner has chosen by its name. One that was put away since is theirs to name (R-610), and
 * what the others make of the sentence by now is of no account.
 */
export function fittingIn(r: Reader, w: Sentence, isIt: (c: Collection) => boolean): Fit | null {
  const c = trackersOf(r, w).find(isIt);
  const values = c === undefined ? undefined : rowIn(r, c, w);
  return c === undefined || values === undefined || values === null ? null : { c, values };
}

/** Those of a space, and those that ship and are not there yet. */
function trackersOf(r: Reader, w: Sentence): Collection[] {
  const there = collectionsIn(r, w.space);
  const more = w.templates
    .filter((x) => !there.some((c) => c.slug === x.slug))
    .map((x): Collection => ({ space: w.space, slug: x.slug, schema: x }));
  return [...there, ...more];
}
/** Undefined when no pattern of the tracker reads the sentence, null when it can be read in two ways. */
function rowIn(r: Reader, c: Collection, w: Sentence): Values | null | undefined {
  const patterns = c.schema.capture ?? [];
  if (patterns.length === 0) return undefined;
  const how = readingFor(r, c, w.at);
  const found: Values[] = [];
  for (const p of patterns) {
    const read = readBy(p, w.words, how);
    if (read === null && readings(p, w.words, how).length > 0) return null;
    if (read !== null && !found.some((x) => same(x, read))) found.push(read);
  }
  return found.length > 1 ? null : found[0];
}
