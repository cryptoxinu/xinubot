import type { Json, JsonObject } from '@xinu/proto';
import { PLACE, saysSomething } from '../capture/patterns.ts';
import { refuse } from './refuse.ts';
import type { Ends, FieldDef, FieldType, Pattern, Slot } from './types.ts';
import { checked, isDay } from './values.ts';

export const MOST_PATTERNS = 5;
const MOST_WORDS = 10;
const MOST_CHARS = 200;
const MOST_UNIT = 20;
/** What a sentence can fill by itself. A person is an id, and no sentence holds one. */
const SAYABLE: ReadonlySet<FieldType> = new Set(['number', 'money', 'text', 'select', 'date']);

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOnly = (v: JsonObject, keys: readonly string[]): boolean =>
  Object.keys(v).every((k) => keys.includes(k));

/** The sentences that are read with no model, at most five. */
export function captureOf(v: Json | undefined, fields: readonly FieldDef[]): Pattern[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MOST_PATTERNS)
    return refuse('capture', `is a list of at most ${MOST_PATTERNS} patterns`);
  return v.map((x) => patternOf(x, fields));
}
export function patternOf(v: Json, fields: readonly FieldDef[]): Pattern {
  if (!isObject(v) || !hasOnly(v, ['words', 'slots'])) return refuse('capture', 'holds {words, slots}');
  const { words, slots = [] } = v;
  const isText = (w: Json): w is string => typeof w === 'string' && w.trim() !== '' && w.length <= MOST_CHARS;
  if (!Array.isArray(words) || words.length === 0 || words.length > MOST_WORDS || !words.every(isText))
    return refuse('capture', `has words: 1 to ${MOST_WORDS} short texts`);
  if (!Array.isArray(slots) || slots.length > MOST_WORDS) return refuse('capture', 'has a list of slots');
  const p: Pattern = { words: words.map((w) => w.trim()), slots: slots.map((s) => slotOf(s, fields)) };
  const names = p.slots.map((s) => s.field);
  if (new Set(names).size < names.length) refuse('capture', 'fills a field twice');
  const places = p.words.flatMap((w) => PLACE.exec(w)?.[1] ?? []);
  const isWhole = places.length === names.length && names.every((n) => places.includes(n));
  if (places.length > 0 && !isWhole) refuse('capture', 'has one place {field} in words for each slot');
  if (!saysSomething(p)) refuse('capture', 'needs a word of its own beside its places');
  return p;
}
function slotOf(v: Json, fields: readonly FieldDef[]): Slot {
  if (!isObject(v) || !hasOnly(v, ['field', 'type', 'unit']))
    return refuse('capture', 'has slots of {field, type, unit}');
  const field = fields.find((f) => f.name === v['field']);
  if (field === undefined || field.type !== v['type'])
    return refuse('capture', 'names a field that is not there, or gives it another type');
  if (!SAYABLE.has(field.type)) refuse('capture', `cannot fill a field of the type ${field.type}`);
  const { unit } = v;
  if (unit === undefined || unit === null) return { field: field.name, type: field.type };
  if (typeof unit !== 'string' || unit.trim() === '' || /\s/.test(unit.trim()) || unit.length > MOST_UNIT)
    return refuse('capture', 'has a unit of one word');
  if (field.type !== 'number' && field.type !== 'money')
    return refuse('capture', 'has a unit only for a number or an amount');
  return { field: field.name, type: field.type, unit: unit.trim() };
}

export function endsOf(v: Json | undefined, fields: readonly FieldDef[]): Ends | null {
  if (v === undefined || v === null) return null;
  const wrong = 'is {on: day}, {goal: {field, op: gte or lte, value}} or {silence: true}';
  if (!isObject(v) || Object.keys(v).length !== 1) return refuse('ends', wrong);
  const { on, goal, silence } = v;
  if (silence === true) return { silence: true };
  if (typeof on === 'string' && isDay(on)) return { on };
  if (!isObject(goal) || !hasOnly(goal, ['field', 'op', 'value'])) return refuse('ends', wrong);
  const field = fields.find((f) => f.name === goal['field']);
  const { op, value = null } = goal;
  if ((field?.type !== 'number' && field?.type !== 'money') || (op !== 'gte' && op !== 'lte'))
    return refuse('ends', wrong);
  const got = checked(field, value);
  return 'wrong' in got ? refuse('ends', wrong) : { goal: { field: field.name, op, value: got.value } };
}
