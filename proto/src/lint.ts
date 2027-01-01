import {
  type Node,
  type RawFile,
  type RawSchema,
  type Route,
  type StoreSchema,
  TYPE_FILES,
  buildSchema,
  getDef,
  refName,
  unionMembers,
  unionTag,
} from './schema.ts';
import { FIRST_WORDS } from './additions.ts';
import { PROTOCOL } from './wire.ts';

export interface Problem {
  rule: string;
  at: string;
}

const ANNOTATIONS = ['description', 'examples', 'x-nullable', 'x-since'];
const KEYWORDS: Record<string, readonly string[]> = {
  ref: ['$ref', 'x-maxSize'],
  const: ['const'],
  union: ['oneOf'],
  either: ['anyOf'],
  json: ['x-json', 'type', 'x-maxSize'],
  object: ['type', 'additionalProperties', 'required', 'properties', 'x-exactlyOne'],
  array: ['type', 'items', 'maxItems'],
  string: ['type', 'enum', 'pattern', 'maxLength', 'x-valuesSince'],
  integer: ['type', 'minimum', 'maximum'],
  number: ['type', 'minimum', 'maximum'],
  boolean: ['type'],
};

function shapeOf(n: Node): string {
  if (n.$ref !== undefined) return 'ref';
  if (n.const !== undefined) return 'const';
  if (n.oneOf !== undefined) return 'union';
  if (n.anyOf !== undefined) return 'either';
  if (n['x-json'] !== undefined) return 'json';
  return n.type ?? 'nothing';
}

const FILE_KEYS = ['$schema', '$id', '$defs', 'x-closed', 'events', 'cards', 'routes', 'methods'];
const ROUTE = /^(GET|POST|PUT|PATCH|DELETE|WS) (\/([a-z-]+|\{[A-Za-z]+\}))+$/;

/** Checks the files against the allowed subset of JSON Schema and the rules of this protocol, whose newest is `max`. */
export function lintSchema(raw: RawSchema, max = PROTOCOL.max): Problem[] {
  const found: Problem[] = [];
  const say = (rule: string, at: string): number => found.push({ rule, at });
  const schema = buildSchema(raw);
  const isType = (n: string): boolean => schema.defs.has(n) || schema.envelopes.has(n);

  /** The first protocol brought nothing: all was new. `may`: a field, a member of a union, or a route. */
  const checkSince = (since: unknown, at: string, may: boolean): void => {
    if (since === undefined) return;
    if (!may) say('since-place', at);
    if (typeof since !== 'number' || !Number.isInteger(since) || since < 2 || since > max)
      say('since-value', at);
  };

  /** `isPart`: a field or a member of a union, which can be new. */
  const checkNode = (
    n: Node,
    at: string,
    file: string,
    top: boolean,
    closed: boolean,
    isPart = false,
  ): void => {
    checkSince(n['x-since'], at, isPart);
    for (const [value, since] of Object.entries(n['x-valuesSince'] ?? {}))
      checkSince(since, `${at} ${value}`, !closed && n.enum?.includes(value) === true);
    const shape = shapeOf(n);
    const allowed = KEYWORDS[shape];
    if (allowed === undefined) return void say('type-refused', at);
    for (const key of Object.keys(n)) {
      if (!allowed.includes(key) && !ANNOTATIONS.includes(key)) say('keyword-refused', `${at} ${key}`);
    }
    if (n['x-json'] !== undefined && n['x-json'] !== true) say('x-json-value', at);
    if (shape === 'json' && n.type !== undefined && n.type !== 'object') say('type-refused', at);
    const size = n['x-maxSize'];
    const free = shape === 'json' || refName(n.$ref ?? '') === 'JsonObject';
    // The Swift side does not count, so the two verdicts on a signed body could differ.
    if (size !== undefined && (!free || closed || !Number.isSafeInteger(size) || size < 1))
      say('size-value', at);
    if (n.$ref !== undefined) checkRef(n.$ref, at, file, closed);
    if (n.const !== undefined && typeof n.const !== 'string' && !Number.isSafeInteger(n.const)) {
      say('const-value', at);
    }
    if (n.items !== undefined) checkNode(n.items, `${at}[]`, file, false, closed);
    if (shape === 'array' && n.items === undefined) say('array-without-items', at);
    if (shape === 'string') checkString(n, at, closed);
    if (shape === 'union') checkUnion(n, at, file, closed);
    if (shape === 'either') checkEither(n, at, file, top, closed);
    // What is signed is canonical JSON, which has whole numbers only.
    if (shape === 'number' && closed) say('closed-has-fraction', at);
    if (shape === 'object') checkObject(n, at, file, top, closed);
  };

  const checkRef = (ref: string, at: string, file: string, closed: boolean): void => {
    const m = /^(?:([a-z]+)\.json)?#\/\$defs\/([A-Za-z0-9]+)$/.exec(ref);
    const [, other = file, name = ''] = m ?? [];
    const target = schema.defs.get(name) ?? schema.envelopes.get(name);
    if (m === null || target?.file !== other) return void say('ref-unknown', `${at} ${ref}`);
    // JsonObject is the free part of a signed body, such as the target of an action.
    if (closed && name !== 'JsonObject' && schema.defs.get(name)?.closed !== true) {
      say('closed-uses-open', `${at} ${name}`);
    }
  };

  const checkString = (n: Node, at: string, closed: boolean): void => {
    if (n.enum !== undefined && (n.enum.length === 0 || new Set(n.enum).size !== n.enum.length)) {
      say('enum-values', at);
    }
    if (n.pattern === undefined) return;
    // The Swift side does not check a pattern, so the two verdicts on a signed body could differ.
    if (closed) say('closed-has-pattern', at);
    let pattern: RegExp;
    try {
      pattern = new RegExp(n.pattern, 'u');
    } catch {
      return void say('pattern-invalid', at);
    }
    if (!/^\^.*\$$/.test(n.pattern)) say('pattern-open', at);
    if (n.examples === undefined || !n.examples.every((e) => pattern.test(e))) say('pattern-example', at);
  };

  const checkUnion = (n: Node, at: string, file: string, closed: boolean): void => {
    for (const [i, m] of (n.oneOf ?? []).entries()) checkNode(m, `${at}|${i}`, file, false, closed, true);
    if ((n.oneOf ?? []).some((m) => m.$ref === undefined)) return void say('union-inline', at);
    if (unionTag(schema, n) === null) return void say('union-tag', at);
    const tags = unionMembers(schema, n).map(([tag]) => tag);
    if (new Set(tags).size !== tags.length) say('union-tag', at);
  };

  /** A reader tells the members apart by their JSON type alone. */
  const checkEither = (n: Node, at: string, file: string, top: boolean, closed: boolean): void => {
    const members = n.anyOf ?? [];
    if (!top || closed) say('either-place', at);
    for (const [i, m] of members.entries()) checkNode(m, `${at}|${i}`, file, false, closed);
    const kinds = members.map((m) =>
      m.$ref === undefined ? shapeOf(m) : shapeOf(schema.defs.get(refName(m.$ref))?.node ?? {}),
    );
    const known = kinds.every((k) => ['string', 'number', 'boolean', 'object'].includes(k));
    if (!known || kinds.length < 2 || new Set(kinds).size !== kinds.length) say('either-members', at);
  };

  const checkObject = (n: Node, at: string, file: string, top: boolean, closed: boolean): void => {
    if (!top) say('object-inline', at);
    if (n.additionalProperties !== false) say('object-open', at);
    const properties = n.properties ?? {};
    for (const r of n.required ?? []) if (!(r in properties)) say('required-unknown', `${at}.${r}`);
    const choice = n['x-exactlyOne'];
    const optional = (c: string): boolean => c in properties && n.required?.includes(c) !== true;
    if (choice !== undefined && (new Set(choice).size < 2 || !choice.every(optional))) say('choice', at);
    for (const [name, p] of Object.entries(properties)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(name)) say('field-name', `${at}.${name}`);
      // What is signed has one form. A new one is a new kind of body, or a break (R-566).
      const canBeNew = !closed && n.required?.includes(name) !== true && !FIRST_WORDS.includes(at);
      checkNode(p, `${at}.${name}`, file, false, closed, canBeNew);
    }
  };

  const names = new Set<string>();
  for (const f of TYPE_FILES) {
    const content = raw[f] as RawFile;
    for (const key of Object.keys(content)) if (!FILE_KEYS.includes(key)) say('file-key', `${f} ${key}`);
    for (const [name, node] of Object.entries(content.$defs ?? {})) {
      if (names.has(name) || schema.envelopes.has(name)) say('name-twice', name);
      names.add(name);
      if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) say('type-name', name);
      checkNode(node, name, f, true, content['x-closed'] === true);
    }
  }

  const refs = (n: Node): string[] => [
    ...(n.$ref === undefined ? [] : [refName(n.$ref)]),
    ...(n.items === undefined ? [] : refs(n.items)),
    ...(n.oneOf ?? []).flatMap(refs),
    ...(n.anyOf ?? []).flatMap(refs),
    ...Object.values(n.properties ?? {}).flatMap(refs),
  ];
  const uses = (name: string): string[] => {
    const e = schema.envelopes.get(name);
    if (e !== undefined) return [e.fields, ...Object.values(e.members)];
    const def = schema.defs.get(name);
    return def === undefined ? [] : refs(def.node);
  };
  // A type that holds itself would let a sender choose the depth.
  const done = new Set<string>();
  const visit = (name: string, path: readonly string[]): void => {
    if (path.includes(name)) return void say('ref-cycle', [...path, name].join(' > '));
    if (done.has(name)) return;
    for (const next of uses(name)) visit(next, [...path, name]);
    done.add(name);
  };
  for (const name of [...schema.defs.keys(), ...schema.envelopes.keys()]) visit(name, []);

  // Everything that arrives from outside has a greatest length.
  const bounded = new Set<string>();
  const needBounds = (n: Node, at: string, closed: boolean): void => {
    const shape = shapeOf(n);
    if (shape === 'array' && n.maxItems === undefined) say('request-unbounded', at);
    if (shape === 'string' && n.enum === undefined && n.maxLength === undefined) say('request-unbounded', at);
    // The free part of a signed body has the bound of the request that carries it.
    const free = shape === 'json' || refName(n.$ref ?? '') === 'JsonObject';
    if (free && !closed && n['x-maxSize'] === undefined) say('request-unbounded', at);
    if (n.items !== undefined) needBounds(n.items, `${at}[]`, closed);
    for (const m of n.anyOf ?? []) needBounds(m, at, closed);
    for (const [name, p] of Object.entries(n.properties ?? {})) needBounds(p, `${at}.${name}`, closed);
    for (const name of refs(n)) {
      if (bounded.has(name) || name === 'JsonObject' || !schema.defs.has(name)) continue;
      bounded.add(name);
      const def = getDef(schema, name);
      needBounds(def.node, name, def.closed);
    }
  };
  for (const def of schema.defs.values()) if (def.closed) needBounds(def.node, def.name, true);

  const carriesOp = (name: string): boolean => {
    const node = schema.defs.get(name)?.node;
    if (node?.oneOf !== undefined) return node.oneOf.every((m) => carriesOp(refName(m.$ref ?? '')));
    return node?.required?.includes('clientOpId') === true;
  };

  const use = (n: Node, at: string, file: string): void => {
    if ((n as { 'x-bytes'?: boolean })['x-bytes'] === true) return;
    if (n.$ref === undefined && n['x-json'] !== true) return void say('body-inline', at);
    checkNode(n, at, file, false, false);
  };
  for (const [type, e] of Object.entries(schema.events)) {
    if (!/^[a-z]+(\.[a-z]+(_[a-z]+)*)?$/.test(type) || !isType(refName(e.payload.$ref ?? '')))
      say('event', type);
  }
  for (const [kind, n] of Object.entries(schema.cards)) {
    if (!/^[a-z_]+$/.test(kind) || !isType(refName(n.$ref ?? ''))) say('card', kind);
  }
  if (getDef(schema, 'CardKind').node.enum?.join() !== Object.keys(schema.cards).join()) {
    say('card-kinds-differ', 'CardKind');
  }
  for (const [id, r] of Object.entries(schema.routes)) {
    for (const part of ['request', 'query', 'response'] as const) {
      const n = r[part];
      if (n !== undefined) use(n, `${id} ${part}`, 'routes');
    }
    for (const n of [...(r.clientFrames ?? []), ...(r.serverFrames ?? [])]) use(n, `${id} frame`, 'routes');
    for (const n of [r.request, r.query, ...(r.clientFrames ?? [])])
      if (n !== undefined) needBounds(n, id, false);
    checkSince(r['x-since'], id, true);
    checkRoute(id, r, say, carriesOp(refName(r.request?.$ref ?? '')));
  }
  for (const [id, m] of Object.entries(schema.methods)) {
    if (!/^[a-z]+(\.[a-z]+)?\.[a-z_]+$/.test(id)) say('method-name', id);
    if (!['daemon', 'helper', 'node'].includes(m.from)) say('method-from', id);
    if (typeof m.changes !== 'boolean') say('method-changes', id);
    use(m.params, `${id} params`, 'helper');
    use(m.result, `${id} result`, 'helper');
    needBounds(m.params, id, false);
  }
  found.push(...lintStore(raw['store'] as StoreSchema));
  return found;
}

function checkRoute(
  id: string,
  r: Route,
  say: (rule: string, at: string) => void,
  /** The request always holds `clientOpId`. */
  op: boolean,
): void {
  if (!ROUTE.test(id)) say('route-name', id);
  if (!['device', 'none', 'node'].includes(r.auth)) say('route-auth', id);
  const read = /^(GET|WS) /.test(id);
  // Of a body that is bytes alone, the address says what they are.
  const isBytes = (r.request as { 'x-bytes'?: boolean } | undefined)?.['x-bytes'] === true;
  if (read ? r.mutation || r.request !== undefined : r.query !== undefined && !isBytes)
    say('route-method', id);
  if (r.mutation !== op) say('mutation-client-op', id);
  if (r.transient === true && !r.mutation) say('route-transient', id);
  if (r.approvalKey !== undefined && (r.approvalKey.length === 0 || r.auth !== 'device')) {
    say('route-approval-key', id);
  }
  const kinds = [...SIGNED_KINDS] as string[];
  for (const k of r.approvalKey ?? []) if (!kinds.includes(k)) say('route-approval-key', `${id} ${k}`);
}

const SIGNED_KINDS = [
  ...['approval', 'grant', 'policy', 'limit', 'proposal', 'automation', 'purge', 'resume', 'folder'],
  ...['resolve', 'release', 'rollback', 'device', 'mandate', 'house_remove', 'house_no_heat', 'link_relay'],
  ...['health_kinds', 'owner_place'],
  ...['house_act', 'house_choice', 'house_camera', 'house_camera_sound', 'house_network'],
  ...[
    'site_fill',
    'code_source',
    'export',
    'restart',
    'call',
    'hosted_notice',
    'retire',
    'restore',
    'plan_leave',
  ],
  ...['answering', 'phone_line'],
  ...['vault_setup', 'vault_choice', 'vault_device', 'vault_rekey', 'vault_show'],
  ...['unlock', 'lock', 'pin'],
] as const;

const COLUMN_TYPES = ['text', 'integer', 'real', 'json', 'flag', 'blob'];
const SQL_NAME = /^[a-z][a-z0-9_]*$/;

export function lintStore(store: StoreSchema): Problem[] {
  const found: Problem[] = [];
  const say = (rule: string, at: string): number => found.push({ rule, at });
  for (const [table, t] of Object.entries(store.tables)) {
    if (!SQL_NAME.test(table)) say('table-name', table);
    if (t.columns['created_at']?.type !== 'integer') say('table-created-at', table);
    for (const [name, c] of Object.entries(t.columns)) {
      const at = `${table}.${name}`;
      if (!SQL_NAME.test(name)) say('column-name', at);
      if (!COLUMN_TYPES.includes(c.type)) say('column-type', at);
      if (!['content', 'metadata'].includes(c.mark)) say('mark-missing', at);
      const want = c.type === 'integer' ? 'number' : 'string';
      const listed = c.type === 'text' || c.type === 'integer';
      if (c.values !== undefined && (!listed || c.values.some((v) => typeof v !== want))) {
        say('column-values', at);
      }
      for (const key of Object.keys(c)) {
        if (!['type', 'optional', 'values', 'mark'].includes(key)) say('column-key', `${at} ${key}`);
      }
    }
    for (const c of [...(t.primaryKey ?? []), ...(t.unique ?? []).flat()]) {
      if (!(c in t.columns)) say('key-column', `${table}.${c}`);
    }
  }
  for (const [name, f] of Object.entries(store.fts)) {
    const sources = [f.source].flat().map((s) => store.tables[s]);
    const lacks = (s: (typeof sources)[number]): boolean =>
      s === undefined || (!Array.isArray(f.source) && f.columns.some((c) => !(c in s.columns)));
    if (sources.some(lacks)) say('fts-source', name);
  }
  for (const [path, p] of Object.entries(store.paths)) {
    if (!['content', 'metadata', 'by_column'].includes(p.mark)) say('mark-missing', path);
    if (!['none', 'own_run'].includes(p.tools)) say('path-tools', path);
  }
  return found;
}
