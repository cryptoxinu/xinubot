import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { isHeard } from '../../systems/audience.ts';
import type { ReadStep } from '../../systems/read-step.ts';
import { findSystem } from '../../systems/rows.ts';
import { IS_PRICE, type ResultRow } from '../ends/rows.ts';
import type { SourceReader } from './class.ts';

/** A price beside its currency is read as one, so that it can be held against the owner's limit. */
function fieldsOf(values: JsonObject): Record<string, string> {
  const { currency } = values;
  const unit = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null;
  return Object.fromEntries(
    Object.entries(values).flatMap(([name, v]) => {
      if (typeof v !== 'string' && typeof v !== 'number') return [];
      const isBare = unit !== null && IS_PRICE.has(name.toLowerCase()) && /^\d+(?:\.\d+)?$/.test(String(v));
      return [[name, isBare ? `${String(v)} ${unit}` : String(v)]];
    }),
  );
}

/**
 * A place of a task that a system of its bot reads (rule 47): one of its steps is called by hand, and what it gives are
 * rows as any others. A system that is held or paused gives none, and the owner is told that nobody looked.
 */
export const toolReader = (readStep: () => ReadStep | null): SourceReader => ({
  whyNot(r, { bot, space, audience, source }) {
    if (source.tool === undefined) return 'names no system that reads it';
    const s = findSystem(r, { bot, slug: source.tool.system });
    return s === null || s.state === 'removed' || s.space !== space || !isHeard(r, audience, s)
      ? 'was read by a system that is gone'
      : null;
  },
  async read({ bot, space, source, automation, mayOpen }, signal) {
    const run = readStep();
    if (run === null || source.tool === undefined || automation === undefined || mayOpen === undefined)
      throw new XinuError('unsupported', 'no system can be asked now', { reason: 'not_in_force' });
    const { system, step } = source.tool;
    const read = await run({ bot, slug: system, step, space, automation, mayOpen }, signal);
    if (read.is === 'not_checked') return read;
    const { rows, ...rest } = read;
    return {
      ...rest,
      rows: rows.map(({ key, values }): ResultRow => ({
        id: key,
        source: source.id,
        kind: 'row',
        fields: fieldsOf(values),
      })),
    };
  },
});
