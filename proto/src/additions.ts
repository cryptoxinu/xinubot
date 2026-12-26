import { type Node, type Schema, refName, unionMembers, unionTag } from './schema.ts';

/**
 * What an app sends only to a daemon that speaks the protocol `since` or a newer one: a route (`at` is empty), a field,
 * or, with `is`, one value of a field. `at` is the way to it in the body: names of fields, `[]` for each entry of a
 * list, and `type=image` where only that member of a union has it.
 */
export interface Addition {
  route: string;
  at: string[];
  is?: string;
  since: number;
}

/** These two say which versions an app speaks, so they are sent before it knows those of the daemon. */
export const FIRST_WORDS = ['HelloRequest', 'StreamHello'];

/** Every `x-since` and `x-valuesSince` that a request can reach, by its route. */
export function additionsOf(schema: Schema): Addition[] {
  const found: Addition[] = [];
  const walk = (n: Node, route: string, at: string[]): void => {
    const add = (place: string[], since: number | undefined, is?: string): void => {
      if (since !== undefined) found.push({ route, at: place, ...(is === undefined ? {} : { is }), since });
    };
    if (n.$ref !== undefined) {
      const node = schema.defs.get(refName(n.$ref))?.node;
      if (node !== undefined) walk(node, route, at);
    }
    for (const [value, since] of Object.entries(n['x-valuesSince'] ?? {})) add(at, since, value);
    for (const [name, p] of Object.entries(n.properties ?? {})) {
      add([...at, name], p['x-since']);
      walk(p, route, [...at, name]);
    }
    if (n.items !== undefined) walk(n.items, route, [...at, '[]']);
    for (const m of n.anyOf ?? []) walk(m, route, at);
    const tag = unionTag(schema, n) ?? '';
    for (const [i, [value]] of (n.oneOf === undefined ? [] : unionMembers(schema, n)).entries()) {
      const member = n.oneOf?.[i] ?? {};
      add([...at, tag], member['x-since'], value);
      walk(member, route, [...at, `${tag}=${value}`]);
    }
  };
  for (const [route, r] of Object.entries(schema.routes)) {
    if (r['x-since'] !== undefined) found.push({ route, at: [], since: r['x-since'] });
    const frames = (r.clientFrames ?? []).filter((f) => !FIRST_WORDS.includes(refName(f.$ref ?? '')));
    for (const n of [r.request, r.query, ...frames]) if (n !== undefined) walk(n, route, []);
  }
  return found;
}
