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

/**
 * The trackers of a space for which the whole sentence is an entry (rule 55), also those that ship and begin with their first
 * row. Null when one of them reads it in two ways: then no code can tell what was meant.
 */
export function fitting(
  r: Reader,
  w: { words: string; space: string; at: number; templates: readonly Template[] },
): Fit[] | null {
  if (!mayBeEntry(w.words)) return [];
  const [there, resting] = [collectionsIn(r, w.space), atRest(r, w.space)];
  const more = w.templates
    .filter((x) => !there.some((c) => c.slug === x.slug))
    .map((x): Collection => ({ space: w.space, slug: x.slug, schema: x }));
  const out: Fit[] = [];
  for (const c of [...there.filter((x) => !resting.has(x.slug)), ...more]) {
    const patterns = c.schema.capture ?? [];
    if (patterns.length === 0) continue;
    const how = readingFor(r, c, w.at);
    const found: Values[] = [];
    for (const p of patterns) {
      const read = readBy(p, w.words, how);
      if (read === null && readings(p, w.words, how).length > 0) return null;
      if (read !== null && !found.some((x) => same(x, read))) found.push(read);
    }
    const [one, ...others] = found;
    if (others.length > 0) return null;
    if (one !== undefined) out.push({ c, values: one });
  }
  return out;
}
