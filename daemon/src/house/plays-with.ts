import type { JsonObject } from '@xinu/proto';
import { type Value, stateOf } from './model.ts';
import type { PartRow } from './rows.ts';

// Speakers name each other by the ids of their maker, and the house by its parts.

const isObject = (v: Value | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const refOf = (p: PartRow): string => p.via?.ref ?? '';

/** What is asked of a speaker, in the words of its maker. Null: the other one is no speaker of the same account. */
export function inRefs(value: Value, parts: readonly PartRow[]): Value | null {
  if (!isObject(value) || value['with'] === undefined) return value;
  const other = parts.find((p) => p.id === value['with']);
  return other === undefined ? null : { with: refOf(other) };
}
/** What a speaker tells, in the words of the house. When it does not say who plays along, that stays as it was. */
export function inParts(value: Value, parts: readonly PartRow[], was?: PartRow): Value {
  if (!isObject(value)) return value;
  const others = value['with'];
  if (Array.isArray(others))
    return { ...value, with: parts.flatMap((p) => (others.includes(refOf(p)) ? [p.id] : [])) };
  const before = was === undefined ? undefined : stateOf(was.state, 'media')?.value;
  return isObject(before) && before['with'] !== undefined ? { ...value, with: before['with'] } : value;
}
/** The parts that play the same as this one, itself first. */
export function groupOf(p: Pick<PartRow, 'id' | 'state'>): string[] {
  const told = stateOf(p.state, 'media')?.value;
  const others = isObject(told) && Array.isArray(told['with']) ? told['with'] : [];
  return [p.id, ...others.map(String)];
}
