import type { Collection } from '../trackers/types.ts';
import type { Fit } from './fitting.ts';
import { type Reading, readings } from './patterns.ts';
import { tokensOf } from './tokens.ts';

/** A display shows a few figures. Whatever has more words is a page, a label or a bill. */
const MOST_TOKENS = 30;
/** So many entries say what size its figures have, and one that is not near them is of another thing. */
const LEAST_BEFORE = 3;
const NEAR = 2;

/**
 * The figure beside a unit that a meter, a scale or a watch shows, for the one tracker that counts in it (R-454). Null when
 * two figures or two trackers fit, or when it is not of the size that this tracker has had.
 */
export function meterOf(text: string, trackers: readonly { c: Collection; how: Reading }[]): Fit | null {
  const all = tokensOf(text);
  if (all.length > MOST_TOKENS) return null;
  const found: Fit[] = [];
  for (const { c, how } of trackers)
    for (const slot of (c.schema.capture ?? []).flatMap(({ slots }) => (slots.length === 1 ? slots : []))) {
      if (slot.type !== 'number' || slot.unit === undefined) continue;
      for (const [i, t] of all.entries()) {
        const unit = all[i + 1];
        if (t.kind !== 'number' || unit === undefined) continue;
        const pattern = { words: [`{${slot.field}}`], slots: [slot] };
        for (const values of readings(pattern, text.slice(t.from, unit.to), how))
          if (!found.some((x) => x.c === c && x.values[slot.field] === values[slot.field]))
            found.push({ c, values });
      }
      const [one] = found;
      if (one?.c === c && !isNear(one.values[slot.field], how.before?.(slot.field) ?? [])) return null;
    }
  return found.length === 1 ? (found[0] ?? null) : null;
}
function isNear(v: unknown, before: readonly number[]): boolean {
  const old = [...before].sort((a, b) => a - b);
  const middle = old[Math.floor(old.length / 2)];
  return (
    typeof v === 'number' &&
    middle !== undefined &&
    old.length >= LEAST_BEFORE &&
    v <= middle * NEAR &&
    v * NEAR >= middle
  );
}
