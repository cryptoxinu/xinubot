import type { ProtocolRange } from '../../../proto/gen/ts/index.ts';
import type { Def, Node, RawSchema, Route, Schema } from '../../../proto/src/schema.ts';
import { buildSchema, refName, unionMembers, unionTag } from '../../../proto/src/schema.ts';

/** What the apps and the daemon of a release say to each other, as `releases/<version>/proto.json` keeps it. */
export interface KeptProtocol {
  protocol: ProtocolRange;
  files: RawSchema;
}

/** An app or a daemon of that release and one of now would not understand each other here. */
export interface Break {
  at: string;
  why: string;
}
/** What an older daemon does not know, with the number that its mark gives. */
export interface New {
  at: string;
  since: number | undefined;
}

/** `sent`: an app sends it, so the daemon has to take it. `read`: an app reads it. */
type Way = 'sent' | 'read';

const kindOf = (n: Node): string => {
  if (n.const !== undefined) return 'one value';
  if (n.oneOf !== undefined) return 'a kind of several';
  if (n.anyOf !== undefined) return 'any of several';
  if (n['x-json'] === true) return n.type === 'object' ? 'a free object' : 'free JSON';
  return n.enum === undefined ? (n.type ?? 'nothing') : 'a list of values';
};
/** Smaller is narrower in the first, larger in the second. */
const MOST = ['maxLength', 'maxItems', 'maximum', 'x-maxSize'] as const;

/**
 * Compares the schemas as they go over the wire: a type may get another name, and one that nobody sends or reads any more
 * is not looked at. So each release can be asked whether its apps still understand the daemon of now, and the other way.
 */
export function compareProtocols(before: RawSchema, now: RawSchema): { breaks: Break[]; added: New[] } {
  const [old, new_] = [buildSchema(before), buildSchema(now)];
  const breaks = new Map<string, Break>();
  const added = new Map<string, New>();
  const say = (at: string, why: string): void => void breaks.set(`${at} ${why}`, { at, why });
  const isNew = (at: string, since: number | undefined): void => void added.set(at, { at, since });
  const seen = new Set<string>();

  interface Side {
    node: Node;
    closed: boolean;
  }
  const opened = (schema: Schema, { node, closed }: Side): Side => {
    if (node.$ref === undefined) return { node, closed };
    const def: Def | undefined = schema.defs.get(refName(node.$ref));
    if (def === undefined) return { node, closed };
    // What a signed body holds is signed too, wherever its type is written down.
    return opened(schema, {
      node: { ...def.node, ...nullOf(node), ...sizeOf(def.node, node) },
      closed: closed || def.closed,
    });
  };

  const compare = (a: Side, b: Side, at: string, way: Way): void => {
    const [was, is] = [refName(a.node.$ref ?? ''), refName(b.node.$ref ?? '')];
    if (was !== '' || is !== '') {
      const [use, useNow] = [useOf(a.node), useOf(b.node)];
      const key = `${way} ${was} ${is} ${use} ${useNow} ${a.closed}`;
      if (seen.has(key)) return;
      seen.add(key);
      // What an envelope can hold is compared below, by its events and cards.
      if (old.envelopes.has(was) || new_.envelopes.has(is)) {
        if (was !== is) say(at, 'became another type');
        return;
      }
      // The same type is met on many ways, and is told once, by its own name. What differs here is said of this place.
      if (was === is && use === useNow) at = was;
    }
    const [x, y] = [opened(old, a), opened(new_, b)];
    if (nullable(x.node) !== nullable(y.node)) say(at, 'can be empty on one side only');
    if (x.closed !== y.closed) say(at, 'is signed on one side only');
    const [kind, kindNow] = [kindOf(x.node), kindOf(y.node)];
    if (kind !== kindNow) return say(at, `was ${kind} and is ${kindNow}`);
    const [p, q] = [x.node, y.node];
    if (p.const !== q.const) say(at, 'has another value');
    limits(p, q, at, way, x.closed);
    if (p.enum !== undefined) values(p, q, at, way, x.closed);
    if (p.items !== undefined && q.items !== undefined)
      compare({ node: p.items, closed: x.closed }, { node: q.items, closed: y.closed }, `${at}[]`, way);
    if (p.oneOf !== undefined) members({ ...x, node: p }, { ...y, node: q }, at, way);
    if (p.anyOf !== undefined) either({ ...x, node: p }, { ...y, node: q }, at, way);
    if (p.type === 'object' && p['x-json'] !== true) fields({ ...x, node: p }, { ...y, node: q }, at, way);
  };

  /** What an app reads may get narrower. What is signed is read by both with the same limits. */
  const limits = (p: Node, q: Node, at: string, way: Way, closed: boolean): void => {
    if (way === 'read' && !closed) return;
    const less = (was: number | undefined, is: number | undefined): boolean =>
      is !== undefined && (was === undefined || is < was);
    const narrower = MOST.some((k) => less(p[k], q[k])) || less(negative(p.minimum), negative(q.minimum));
    const other = closed && [...MOST, 'minimum' as const].some((k) => p[k] !== q[k]);
    if (narrower || other) say(at, 'has a narrower limit');
    if (p.pattern !== q.pattern) say(at, 'has another pattern');
  };

  const values = (p: Node, q: Node, at: string, way: Way, closed: boolean): void => {
    for (const v of p.enum ?? []) if (!q.enum?.includes(v)) say(`${at}=${v}`, 'is gone');
    for (const v of q.enum ?? []) {
      if (p.enum?.includes(v)) continue;
      if (closed) say(`${at}=${v}`, 'is new in what is signed');
      else if (way === 'sent') isNew(`${at}=${v}`, q['x-valuesSince']?.[v]);
    }
  };

  const members = (x: Side, y: Side, at: string, way: Way): void => {
    if (unionTag(old, x.node) !== unionTag(new_, y.node)) return say(at, 'is told apart by another field');
    const now = new Map(
      unionMembers(new_, y.node).map(([value], i) => [value, y.node.oneOf?.[i] ?? {}] as const),
    );
    const had = new Set<string>();
    for (const [i, [value]] of unionMembers(old, x.node).entries()) {
      had.add(value);
      const node = now.get(value);
      if (node === undefined) say(`${at}=${value}`, 'is gone');
      else compare({ ...x, node: x.node.oneOf?.[i] ?? {} }, { ...y, node }, `${at}=${value}`, way);
    }
    for (const [value, node] of now) {
      if (had.has(value)) continue;
      // An app reads around a member that it does not know, but not in what is signed.
      if (way === 'sent') isNew(`${at}=${value}`, node['x-since']);
      else if (y.closed) say(`${at}=${value}`, 'is new in what is signed');
    }
  };

  const either = (x: Side, y: Side, at: string, way: Way): void => {
    const by = (schema: Schema, s: Side): Map<string, Node> =>
      new Map((s.node.anyOf ?? []).map((m) => [kindOf(opened(schema, { ...s, node: m }).node), m]));
    const [was, is] = [by(old, x), by(new_, y)];
    if ([...was.keys()].sort().join() !== [...is.keys()].sort().join())
      return say(at, 'can be of other kinds');
    for (const [kind, node] of was) compare({ ...x, node }, { ...y, node: is.get(kind) ?? {} }, at, way);
  };

  const fields = (x: Side, y: Side, at: string, way: Way): void => {
    const [p, q] = [x.node, y.node];
    const [was, is] = [p.properties ?? {}, q.properties ?? {}];
    const must = (n: Node, name: string): boolean => n.required?.includes(name) === true;
    for (const [name, node] of Object.entries(was)) {
      const next = is[name];
      if (next === undefined) say(`${at}.${name}`, 'is gone');
      else {
        // Whoever is older leaves it out, or needs it.
        if (must(p, name) !== must(q, name)) say(`${at}.${name}`, 'is needed on one side only');
        compare({ ...x, node }, { ...y, node: next }, `${at}.${name}`, way);
      }
    }
    for (const [name, node] of Object.entries(is)) {
      if (name in was) continue;
      if (y.closed) say(`${at}.${name}`, 'is new in what is signed');
      else if (must(q, name)) say(`${at}.${name}`, 'is new and always needed');
      else if (way === 'sent') isNew(`${at}.${name}`, node['x-since']);
    }
    if (p['x-exactlyOne']?.join() !== q['x-exactlyOne']?.join()) say(at, 'has another choice of one');
  };

  const open = (node: Node): Side => ({ node, closed: false });
  const pair = (a: Node | undefined, b: Node | undefined, at: string, way: Way): void => {
    if (a !== undefined && b !== undefined) compare(open(a), open(b), at, way);
    else if (a !== undefined) say(at, 'is gone');
    // Nothing was asked until now, so each field that can be asked is new.
    else if (b !== undefined && way === 'sent') compare(open(NOTHING), opened(new_, open(b)), at, way);
  };
  for (const [id, r] of Object.entries(old.routes)) {
    const is: Route | undefined = new_.routes[id];
    if (is === undefined) {
      say(id, 'is gone');
      continue;
    }
    const rights = (x: Route): string => [x.auth, x.mutation, x.transient === true].join();
    if (rights(r) !== rights(is)) say(id, 'is asked in another way');
    const kinds = (x: Route): string[] => x.approvalKey ?? [];
    const [had, has] = [kinds(r), kinds(is)];
    if ((had.length === 0) !== (has.length === 0) || had.some((k) => !has.includes(k)))
      say(id, 'needs another signature');
    else if ((r.approvalKeyWhen ?? '') !== (is.approvalKeyWhen ?? ''))
      say(id, 'needs a signature at other times');
    pair(r.request, is.request, `${id} request`, 'sent');
    pair(r.query, is.query, `${id} query`, 'sent');
    pair(r.response, is.response, `${id} answer`, 'read');
    for (const [way, list, next] of [
      ['sent', r.clientFrames, is.clientFrames],
      ['read', r.serverFrames, is.serverFrames],
    ] as const)
      for (const [i, n] of (list ?? []).entries()) pair(n, next?.[i], `${id} frame ${i + 1}`, way);
    // A daemon closes a stream on which it hears a frame that it does not know, and no mark keeps an app from sending one.
    for (const i of (is.clientFrames ?? []).keys())
      if (i >= (r.clientFrames ?? []).length)
        say(`${id} frame ${i + 1}`, 'is new, and an older daemon ends the stream');
  }
  for (const [id, r] of Object.entries(new_.routes)) if (!(id in old.routes)) isNew(id, r['x-since']);
  const said = (a: Record<string, Node>, b: Record<string, Node>): void => {
    for (const [name, node] of Object.entries(a)) pair(node, b[name], name, 'read');
  };
  const payloads = (s: Schema): Record<string, Node> =>
    Object.fromEntries(Object.entries(s.events).map(([type, e]) => [type, e.payload]));
  said(payloads(old), payloads(new_));
  said(old.cards, new_.cards);
  for (const [type, e] of Object.entries(old.events))
    if ((e.live === true) !== (new_.events[type]?.live === true)) say(type, 'is kept on one side only');
  // What is signed travels as text, so no route leads to its type.
  for (const [name, { closed }] of old.defs) {
    if (!closed) continue;
    const ref = { $ref: `#/$defs/${name}` };
    if (new_.defs.has(name)) pair(ref, ref, name, 'sent');
    else say(name, 'is gone');
  }
  // The outer fields of every event and card.
  for (const name of ['EventFields', 'LiveFields', 'CardFields']) {
    const ref = { $ref: `#/$defs/${name}` };
    pair(ref, ref, name, 'read');
  }
  return { breaks: [...breaks.values()], added: [...added.values()] };
}

const NOTHING: Node = { type: 'object', additionalProperties: false, required: [], properties: {} };
const nullable = (n: Node): boolean => n['x-nullable'] === true;
const nullOf = (n: Node): Node => (nullable(n) ? { 'x-nullable': true } : {});
/** The most that counts where a type is used: the validator asks for the limit there and for that of the type. */
const sizeOf = (def: Node, use: Node): Node => {
  const [most] = [def, use].flatMap((n) => n['x-maxSize'] ?? []).sort((a, b) => a - b);
  return most === undefined ? {} : { 'x-maxSize': most };
};
/** What stands beside a `$ref`. Two uses of one type that differ in it are two comparisons. */
const useOf = (n: Node): string => `${nullable(n)} ${n['x-maxSize'] ?? 'any'}`;
const negative = (n: number | undefined): number | undefined => (n === undefined ? undefined : -n);
