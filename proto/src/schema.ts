import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The files of `proto/schema/`. The first eight hold types; the last two hold lists. */
export const TYPE_FILES = [
  'common',
  'signing',
  'views',
  'entities',
  'events',
  'cards',
  'routes',
  'helper',
  'recipe',
] as const;
export const FILES = [...TYPE_FILES, 'tools', 'store'] as const;
export type TypeFile = (typeof TYPE_FILES)[number];

export interface Node {
  $ref?: string;
  type?: 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean';
  const?: string | number;
  enum?: string[];
  oneOf?: Node[];
  /** A value that is one of these, each of another JSON type: a text, a number, a yes or no, or one kind of object. */
  anyOf?: Node[];
  properties?: Record<string, Node>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Node;
  maxItems?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  description?: string;
  examples?: string[];
  'x-json'?: boolean;
  /** The most that a free value of a request may hold, as `sizeOf` counts it. */
  'x-maxSize'?: number;
  'x-nullable'?: boolean;
  /** Optional fields of an object, of which a value has one and no more. */
  'x-exactlyOne'?: string[];
  /** The number of the protocol that brought this field, or this member of a union (R-566). */
  'x-since'?: number;
  /** The same for values of a list. */
  'x-valuesSince'?: Record<string, number>;
}

export interface Def {
  name: string;
  file: TypeFile;
  node: Node;
  /** A signed body: an unknown field, kind or value is refused. */
  closed: boolean;
}

/** A frame that says in `tag` what its `content` holds; the other fields are those of the type `fields`. */
export interface Envelope {
  name: string;
  file: TypeFile;
  fields: string;
  tag: string;
  content: string;
  members: Record<string, string>;
}

export interface Route {
  auth: 'device' | 'none' | 'node';
  mutation: boolean;
  transient?: boolean;
  approvalKey?: string[];
  approvalKeyWhen?: string;
  request?: Node;
  query?: Node;
  response?: Node;
  clientFrames?: Node[];
  serverFrames?: Node[];
  /** The number of the protocol that brought it. */
  'x-since'?: number;
}

export interface Method {
  from: 'daemon' | 'helper' | 'node';
  /** After such a call without an answer nobody knows whether it was carried out, and nobody repeats it. */
  changes: boolean;
  params: Node;
  result: Node;
}

export interface Tool {
  load: 'always' | 'deferred';
  lane: string;
  labels: string[];
  privateWhen?: string;
  operations: Record<string, { effect: string; floor?: string; labels?: string[] }>;
}

export interface Column {
  type: 'text' | 'integer' | 'real' | 'json' | 'flag' | 'blob';
  optional?: boolean;
  values?: (string | number)[];
  mark: 'content' | 'metadata';
}

export interface StoreSchema {
  tables: Record<string, { columns: Record<string, Column>; primaryKey?: string[]; unique?: string[][] }>;
  /** A mirror of several tables has columns of its own, which code puts together from theirs. */
  fts: Record<string, { source: string | string[]; columns: string[] }>;
  paths: Record<string, { mark: string; tools: string }>;
}

export interface RawFile {
  $defs?: Record<string, Node>;
  'x-closed'?: boolean;
  events?: Record<string, { payload: Node; live?: boolean }>;
  cards?: Record<string, Node>;
  routes?: Record<string, Route>;
  methods?: Record<string, Method>;
  tools?: Record<string, Tool>;
}

export type RawSchema = Record<string, RawFile | StoreSchema>;

export interface Schema {
  defs: Map<string, Def>;
  envelopes: Map<string, Envelope>;
  events: Record<string, { payload: Node; live?: boolean }>;
  cards: Record<string, Node>;
  routes: Record<string, Route>;
  methods: Record<string, Method>;
  tools: Record<string, Tool>;
  store: StoreSchema;
}

export const TAGS = ['type', 'kind', 'channel'] as const;

export const refName = (ref: string): string => ref.slice(ref.lastIndexOf('/') + 1);

export function readRaw(root: string): RawSchema {
  return Object.fromEntries(
    FILES.map((f) => [
      f,
      JSON.parse(readFileSync(join(root, 'proto/schema', `${f}.json`), 'utf8')) as RawFile | StoreSchema,
    ]),
  );
}

/** Puts the files together. It expects files that the linter has passed. */
export function buildSchema(raw: RawSchema): Schema {
  const file = (name: string): RawFile => (raw[name] ?? {}) as RawFile;
  const defs = new Map<string, Def>();
  for (const f of TYPE_FILES) {
    for (const [name, node] of Object.entries(file(f).$defs ?? {})) {
      defs.set(name, { name, file: f, node, closed: file(f)['x-closed'] === true });
    }
  }
  const events = file('events').events ?? {};
  const cards = file('cards').cards ?? {};
  const members = (live: boolean): Record<string, string> =>
    Object.fromEntries(
      Object.entries(events)
        .filter(([, e]) => (e.live === true) === live)
        .map(([type, e]) => [type, refName(e.payload.$ref ?? '')]),
    );
  const frame = { file: 'events', tag: 'type', content: 'payload' } as const;
  const envelopes: Envelope[] = [
    { ...frame, name: 'EventFrame', fields: 'EventFields', members: members(false) },
    { ...frame, name: 'LiveFrame', fields: 'LiveFields', members: members(true) },
    {
      ...{ name: 'CardRecord', file: 'cards', fields: 'CardFields', tag: 'kind', content: 'body' },
      members: Object.fromEntries(Object.entries(cards).map(([kind, n]) => [kind, refName(n.$ref ?? '')])),
    },
  ];
  return {
    defs,
    envelopes: new Map(envelopes.map((e) => [e.name, e])),
    events,
    cards,
    routes: file('routes').routes ?? {},
    methods: file('helper').methods ?? {},
    tools: file('tools').tools ?? {},
    store: raw['store'] as StoreSchema,
  };
}

export function getDef(schema: Pick<Schema, 'defs'>, name: string): Def {
  const def = schema.defs.get(name);
  if (def === undefined) throw new Error(`no type named ${name}`);
  return def;
}

/** The field that tells the members of a union apart, or null when there is none. */
export function unionTag(schema: Pick<Schema, 'defs'>, node: Node): string | null {
  const members = (node.oneOf ?? []).map((m) => schema.defs.get(refName(m.$ref ?? ''))?.node);
  const tag = TAGS.find((t) => members.every((m) => typeof m?.properties?.[t]?.const === 'string'));
  return tag ?? null;
}

/** The members of a union as [value of the tag, type name]. */
export function unionMembers(schema: Pick<Schema, 'defs'>, node: Node): [string, string][] {
  const tag = unionTag(schema, node);
  return (node.oneOf ?? []).map((m) => {
    const name = refName(m.$ref ?? '');
    return [String(getDef(schema, name).node.properties?.[tag ?? '']?.const), name];
  });
}

/** `thread.created` and `needs_owner` as `threadCreated` and `needsOwner`. */
export const camel = (s: string): string =>
  s.replace(/[^A-Za-z0-9]+([A-Za-z0-9])/g, (_, c: string) => c.toUpperCase());
export const pascal = (s: string): string => camel(s).replace(/^./, (c) => c.toUpperCase());
