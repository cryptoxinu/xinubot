import type { Json, JsonObject } from '../gen/ts/index.ts';
import { typeNames } from './gen-ts.ts';
import { type Node, type Schema, getDef, refName, unionMembers } from './schema.ts';

const WORDS = ['A plain word', 'Größe 5 µm', 'שלום', '日本語', '👩‍🚀 launch', 'line\nbreak "quoted"'];

/** Cut between two characters, never inside one. */
const short = (text: string, max: number): string =>
  Array.from(text).reduce((kept, c) => (kept.length + c.length > max ? kept : kept + c), '');

/** One value for each type, and for each member of a union, frame or choice: once with every field, once with the fewest. */
export function generateFixtures(schema: Schema): string {
  let n = 0;
  const sample = (node: Node, full: boolean): Json => {
    n++;
    if (node.$ref !== undefined) return first(refName(node.$ref), full);
    if (node['x-nullable'] === true && !full) return null;
    if (node.const !== undefined) return node.const;
    if (node['x-json'] === true) {
      const free = { note: WORDS[n % WORDS.length] ?? '', list: [1, true, null], nested: { a: -1 } };
      return node.type === 'object' || full ? free : null;
    }
    if (node.enum !== undefined) return node.enum[n % node.enum.length] ?? '';
    if (node.anyOf !== undefined) return sample(node.anyOf[0] ?? {}, full);
    if (node.oneOf !== undefined) return first(unionMembers(schema, node)[0]?.[1] ?? '', full);
    if (node.type === 'object') return fields(node, full);
    if (node.type === 'array') return full ? [sample(node.items ?? {}, true)] : [];
    if (node.type === 'integer')
      return full
        ? Math.min(node.maximum ?? Number.MAX_SAFE_INTEGER, 1_800_000_000 + n)
        : (node.minimum ?? 0);
    if (node.type === 'number')
      return full ? Math.min(node.maximum ?? 1e6, (node.minimum ?? 0) + n + 0.25) : (node.minimum ?? 0);
    if (node.type === 'boolean') return n % 2 === 0;
    return (
      node.examples?.[0] ?? (full ? short(WORDS[n % WORDS.length] ?? '', node.maxLength ?? Infinity) : '')
    );
  };
  const fields = (node: Node, full: boolean, chosen = node['x-exactlyOne']?.[0]): JsonObject => {
    const wanted = (name: string): boolean =>
      node['x-exactlyOne']?.includes(name) === true
        ? name === chosen
        : full || node.required?.includes(name) === true;
    return Object.fromEntries(
      Object.entries(node.properties ?? {})
        .filter(([name]) => wanted(name))
        .map(([name, p]) => [name, sample(p, full)]),
    );
  };
  const members = (name: string, full: boolean): Json[] => {
    const e = schema.envelopes.get(name);
    if (e !== undefined) {
      return Object.entries(e.members).map(([tag, type]) => ({
        ...(first(e.fields, full) as JsonObject),
        [e.tag]: tag,
        [e.content]: first(type, full),
      }));
    }
    const { node } = getDef(schema, name);
    const choice = node['x-exactlyOne'];
    if (choice !== undefined) return choice.map((name) => fields(node, full, name));
    if (node.anyOf !== undefined) return node.anyOf.map((m) => sample(m, full));
    if (node.oneOf === undefined) return [sample(node, full)];
    return unionMembers(schema, node).map(([, member]) => first(member, full));
  };
  const first = (name: string, full: boolean): Json => {
    const e = schema.envelopes.get(name);
    return (e === undefined ? sample(getDef(schema, name).node, full) : members(name, full)[0]) ?? null;
  };
  const lines = typeNames(schema).flatMap((type) => {
    const values = [...members(type, true), ...members(type, false)].map((v) => JSON.stringify(v));
    return [...new Set(values)].map((value) => `  { "type": ${JSON.stringify(type)}, "value": ${value} }`);
  });
  return `[\n${lines.join(',\n')}\n]\n`;
}
