import type { Json, JsonObject } from '@xinu/proto';
import type { HouseRule } from './types.ts';

/**
 * A piece of the sentence of a rule. One with a `field` is a pill: `value` is what the rule says there, and a choice is
 * what it would say instead. An object is laid over the one that stands there, and a null in it takes a name away.
 */
export type RuleSpan =
  { text: string } | { text: string; field: string; value: Json; choices?: { text: string; value: Json }[] };
export type Pill = Extract<RuleSpan, { field: string }>;
export const isPill = (s: RuleSpan): s is Pill => 'field' in s;

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const laidOver = (on: Json | undefined, value: Json): Json => {
  if (!isObject(value)) return value;
  const merged = { ...(isObject(on) ? on : {}), ...value };
  return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== null));
};

function put(at: Json | undefined, [step, ...rest]: readonly string[], value: Json): Json {
  if (step === undefined) return laidOver(at, value);
  if (/^\d+$/.test(step)) {
    const list = Array.isArray(at) ? [...at] : [];
    list[Number(step)] = put(list[Number(step)], rest, value);
    return list;
  }
  const on = isObject(at) ? at : {};
  return { ...on, [step]: put(on[step], rest, value) };
}
/** The rule with one field of it set. Whether it is still a rule is for `checkRule` to say. */
export const withField = (rule: Json, field: string, value: Json): Json => put(rule, field.split('.'), value);

/** What the pills of a sentence say, read back. A sentence that says less than its rule does not give it back (ST-309). */
export const ruleOf = (spans: readonly RuleSpan[]): HouseRule =>
  spans
    .filter(isPill)
    .reduce<Json>((rule, p) => withField(rule, p.field, p.value), {}) as unknown as HouseRule;

export const textOf = (spans: readonly RuleSpan[]): string => spans.map((s) => s.text).join('');
