import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import type { JSONSchema } from '../models/types.ts';
import { DIALECT_2020, argsText } from '../tools/schema.ts';
import { oneLine } from './results.ts';

/** One tool as its server offers it now, cut to what we use of it. Its words are the server's. */
export interface OfferedTool {
  name: string;
  /** Over everything that the server says of it, before anything was cut. */
  digest: string;
  title?: string;
  description: string;
  /** Of the arguments: without references, and each text in it at most 200 plain characters. */
  schema: JsonObject;
  /** Arguments that the server wants to see in a header too, by the names of the fields that lead to them. */
  headers?: { path: string[]; header: string }[];
  /** What the server says of its effect. It sets nothing. */
  claims?: ('read_only' | 'destructive' | 'idempotent' | 'closed_world')[];
  /** Something of it is left out here, so no bot sees it either. The digest covers it. */
  isCut?: true;
  /** What the owner has signed under this name, when this is another one. */
  before?: Omit<OfferedTool, 'before'>;
}
export interface LeftOut {
  name: string;
  why: string;
}

/** Rule 20. */
export const MAX_TOOLS = 200;
export const MAX_SCHEMA_BYTES = 8 * 1024;
/** The sheet shows it once as it is and once as it was, and a change of the policy ends at 1 MB in all. */
const MAX_LIST_BYTES = 250_000;
export const MAX_DESCRIPTION = 2000;
const MAX_TEXT = 200;
const MAX_LEFT_OUT = 50;
/** So many parts may a schema have once its references are written out. */
const MAX_PARTS = 5000;
const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
/** The name under which a server's published resources are read. */
export const RESOURCES = 'resources';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What is signed of a tool: its name, all of its words, its schemas and what it claims (rule 20). */
export function toolDigest(tool: JsonObject): string {
  const { name = '', title, description = '', inputSchema = {}, outputSchema, annotations } = tool;
  return sha256Hex(
    argsText({
      ...{ name, description, inputSchema },
      ...(title === undefined ? {} : { title }),
      ...(outputSchema === undefined ? {} : { outputSchema }),
      ...(annotations === undefined ? {} : { annotations }),
    }),
  );
}

class Unfit extends Error {}

/**
 * The tools that can be used here, and the names of the rest. `isRemote`: over HTTP a wrong wish for a header leaves the
 * tool out, as the protocol says; elsewhere nobody reads it. `clean`: without secrets.
 */
export function readTools(
  given: readonly JsonObject[],
  o: { isRemote: boolean; clean: (text: string) => string },
): { list: OfferedTool[]; leftOut: LeftOut[] } {
  const list: OfferedTool[] = [];
  const leftOut: LeftOut[] = [];
  const names = new Set<string>();
  let bytes = 0;
  const leave = (name: string, why: string): void => {
    if (leftOut.length < MAX_LEFT_OUT) leftOut.push({ name: o.clean(oneLine(name, 80)) || '(no name)', why });
  };
  for (const tool of given) {
    const name = typeof tool['name'] === 'string' ? tool['name'] : '';
    try {
      if (!NAME.test(name)) throw new Unfit('its name has other signs than letters, digits, _, . and -');
      const same = name.toLowerCase();
      if (same === RESOURCES) throw new Unfit('its name is the one for what the server publishes');
      if (names.has(same)) throw new Unfit('another tool has the same name');
      names.add(same);
      if (list.length >= MAX_TOOLS) throw new Unfit(`only the first ${MAX_TOOLS} tools are used`);
      const read = offered(name, tool, o);
      bytes += Buffer.byteLength(JSON.stringify(read));
      if (bytes > MAX_LIST_BYTES) throw new Unfit('the list of tools is too long');
      list.push(read);
    } catch (e) {
      if (!(e instanceof Unfit)) throw e;
      leave(name, e.message);
    }
  }
  return { list, leftOut };
}

function offered(
  name: string,
  tool: JsonObject,
  o: { isRemote: boolean; clean: (text: string) => string },
): OfferedTool {
  const raw = tool['inputSchema'];
  if (!isObject(raw)) throw new Unfit('it does not say which arguments it takes');
  if (Buffer.byteLength(JSON.stringify(raw)) > MAX_SCHEMA_BYTES)
    throw new Unfit('its arguments are described in more than 8 KB');
  if ((raw['type'] ?? 'object') !== 'object') throw new Unfit('its arguments are no object');
  const words = (v: Json | undefined, most: number): string => o.clean(oneLine(v, most));
  const headers = o.isRemote ? headersOf(raw) : [];
  const title = words(tool['title'], MAX_TEXT);
  const claims = claimsOf(tool['annotations']);
  const { schema, isCut } = plainSchema(raw, o.clean);
  const isMore =
    isCut ||
    tool['outputSchema'] !== undefined ||
    isLonger(tool['title'], MAX_TEXT) ||
    isLonger(tool['description'], MAX_DESCRIPTION);
  return {
    ...{ name, digest: toolDigest(tool), description: words(tool['description'], MAX_DESCRIPTION) },
    ...(title === '' ? {} : { title }),
    schema: { ...schema, type: 'object' },
    ...(headers.length === 0 ? {} : { headers }),
    ...(claims.length === 0 ? {} : { claims }),
    ...(isMore ? { isCut: true as const } : {}),
  };
}
const isLonger = (v: Json | undefined, most: number): boolean => oneLine(v, Infinity).length > most;

function claimsOf(v: Json | undefined): NonNullable<OfferedTool['claims']> {
  if (!isObject(v)) return [];
  return [
    ...(v['readOnlyHint'] === true ? (['read_only'] as const) : []),
    ...(v['destructiveHint'] === true ? (['destructive'] as const) : []),
    ...(v['idempotentHint'] === true ? (['idempotent'] as const) : []),
    ...(v['openWorldHint'] === false ? (['closed_world'] as const) : []),
  ];
}

const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const PLAIN = new Set(['string', 'integer', 'boolean']);
/** The wishes for headers. They may stand only on plain fields that names alone lead to. */
function headersOf(schema: JsonObject): NonNullable<OfferedTool['headers']> {
  const found: NonNullable<OfferedTool['headers']> = [];
  const seen = new Set<string>();
  const unfit = (): never => {
    throw new Unfit('it wants an argument in a header in a way that is not allowed');
  };
  const look = (v: Json, path: string[] | null, depth: number): void => {
    if (depth > 64) unfit();
    if (Array.isArray(v)) return v.forEach((x) => look(x, null, depth + 1));
    if (!isObject(v)) return;
    for (const [key, x] of Object.entries(v)) {
      if (key === 'x-mcp-header') {
        if (typeof x !== 'string' || !TOKEN.test(x) || seen.has(x.toLowerCase())) return unfit();
        const { type } = v;
        if (path === null || path.length === 0 || typeof type !== 'string' || !PLAIN.has(type))
          return unfit();
        seen.add(x.toLowerCase());
        found.push({ path, header: x });
      } else if (key === 'properties' && isObject(x))
        for (const [name, field] of Object.entries(x))
          look(field, path === null ? null : [...path, name], depth + 1);
      else look(x, null, depth + 1);
    }
  };
  look(schema, [], 0);
  return found;
}
/** The headers of one call. An argument that is not there, or is null, has none. */
export function headerValues(tool: Pick<OfferedTool, 'headers'>, args: JsonObject): Record<string, string> {
  const values: Record<string, string> = {};
  for (const { path, header } of tool.headers ?? []) {
    let at: Json | undefined = args;
    for (const name of path) at = isObject(at) && Object.hasOwn(at, name) ? at[name] : undefined;
    if (typeof at === 'string' || typeof at === 'number' || typeof at === 'boolean')
      values[header] = String(at);
  }
  return values;
}

const DROPPED = new Set([
  ...['$id', '$schema', '$comment', '$anchor', '$dynamicAnchor', '$recursiveAnchor', '$vocabulary', 'id'],
  ...['$defs', 'definitions', 'x-mcp-header', 'markdownDescription', 'readOnly', 'writeOnly', 'deprecated'],
]);
const REFERENCES = ['$ref', '$dynamicRef', '$recursiveRef'];
const NAMED = new Set(['properties', 'patternProperties', 'dependentSchemas']);
const VALUES = new Set(['enum', 'const', 'examples', 'default']);

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const isType = (v: Json): boolean => typeof v === 'string' && TYPES.has(v);
/**
 * Whether a part that the sheet shows in words of its own is what it has to be. In any other form it could hold words
 * that a bot reads and the owner does not see, and it says nothing of the arguments.
 */
function isInForm(k: string, v: Json): boolean {
  if (k === 'type') return isType(v) || (Array.isArray(v) && v.length > 0 && v.every(isType));
  if (k === 'required') return Array.isArray(v) && v.every((x) => typeof x === 'string');
  return !NAMED.has(k) || isObject(v);
}

/**
 * The schema without references, so that nothing is ever fetched and no reader has to follow one. A reference to itself
 * and one that leads out of the schema stand for anything: the server looks at its arguments itself. A schema that grows
 * beyond all bounds is none.
 */
function plainSchema(
  root: JsonObject,
  clean: (text: string) => string,
): { schema: JsonObject; isCut: boolean } {
  let parts = 0;
  let isCut = false;
  function words(v: string): string {
    isCut ||= isLonger(v, MAX_TEXT);
    return clean(oneLine(v, MAX_TEXT));
  }
  const isLong = (v: Json): boolean =>
    typeof v === 'string' ? v.length > MAX_TEXT || clean(v) !== v : JSON.stringify(v).length > 2000;

  function plain(v: Json, inside: readonly string[]): Json {
    if ((parts += 1) > MAX_PARTS || inside.length > 64) throw new Unfit('its arguments are too tangled');
    if (Array.isArray(v)) return v.map((x) => plain(x, inside));
    if (!isObject(v)) return typeof v === 'string' ? words(v) : v;
    const own: JsonObject = {};
    for (const [k, x] of Object.entries(v)) {
      if (DROPPED.has(k) || REFERENCES.includes(k)) continue;
      if (!isInForm(k, x)) isCut = true;
      else if (NAMED.has(k) && isObject(x)) {
        for (const name of Object.keys(x))
          if (name.length > 64 || oneLine(name) !== name || clean(name) !== name)
            throw new Unfit('an argument has an odd name');
        own[k] = Object.fromEntries(Object.entries(x).map(([name, s]) => [name, plain(s, inside)]));
      } else if (VALUES.has(k)) {
        // One that is cut would be another value, so a long one is left to the server.
        if ((Array.isArray(x) ? x : [x]).some(isLong)) isCut = true;
        else own[k] = x;
      } else own[k] = plain(x, inside);
    }
    const ref = REFERENCES.map((k) => v[k]).find((x) => x !== undefined);
    if (ref === undefined) return own;
    const to = typeof ref === 'string' && !inside.includes(ref) ? targetOf(root, ref) : undefined;
    if (to === undefined || typeof ref !== 'string') return own;
    const there = plain(to, [...inside, ref]);
    if (Object.keys(own).length === 0) return there;
    if (!isObject(there)) return own;
    const clash = Object.keys(own).some((k) => k !== 'description' && k !== 'title' && k in there);
    return clash ? { allOf: [there, own] } : { ...there, ...own };
  }

  const made = plain(root, ['#']);
  return { schema: isObject(made) ? made : {}, isCut };
}
function targetOf(root: JsonObject, ref: string): Json | undefined {
  if (!ref.startsWith('#/')) return undefined;
  let at: Json | undefined = root;
  for (const part of ref.slice(2).split('/')) {
    const key = decode(part).replaceAll('~1', '/').replaceAll('~0', '~');
    at = (isObject(at) || Array.isArray(at)) && Object.hasOwn(at, key) ? (at as JsonObject)[key] : undefined;
  }
  return at;
}
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Patterns of a stranger can take for ever on a text of a model, and the server checks its arguments itself. */
const UNCHECKED = new Set(['pattern', 'format', 'uniqueItems', 'contentEncoding', 'contentMediaType']);
const JOINING = [
  'allOf',
  'anyOf',
  'oneOf',
  'if',
  'then',
  'else',
  'not',
  'dependentSchemas',
  'unevaluatedProperties',
];
const checks = new Map<string, JSONSchema>();
const KEPT_CHECKS = 500;

/** What a call is held against before the policy sees it (rule 21). The same object for the same tool, as it is compiled. */
export function checkOf(tool: Pick<OfferedTool, 'digest' | 'schema'>): JSONSchema {
  const known = checks.get(tool.digest);
  if (known !== undefined) return known;
  let isOld = false;
  const loosened = (v: Json, isNames = false): Json => {
    if (Array.isArray(v)) return v.map((x) => loosened(x));
    if (!isObject(v)) return v;
    if (Array.isArray(v['items']) && !isNames) isOld = true;
    const kept: JsonObject = {};
    for (const [k, x] of Object.entries(v)) {
      if (isNames) kept[k] = loosened(x);
      else if (k === 'patternProperties') kept['additionalProperties'] = true;
      else if (UNCHECKED.has(k) || (k === 'additionalProperties' && 'patternProperties' in v)) continue;
      else kept[k] = VALUES.has(k) ? x : loosened(x, NAMED.has(k));
    }
    return kept;
  };
  const made = loosened(tool.schema) as JsonObject;
  // Which fields it knows then stands in more than one place.
  if (!('additionalProperties' in made) && JOINING.some((k) => k in made))
    made['additionalProperties'] = true;
  const check: JSONSchema = isOld ? made : { ...made, $schema: DIALECT_2020 };
  const [oldest] = checks.keys();
  if (checks.size >= KEPT_CHECKS && oldest !== undefined) checks.delete(oldest);
  checks.set(tool.digest, check);
  return check;
}

/** Letters, digits and spaces: whatever else a name holds could be read as more than a name (rule 19). */
export const plainWords = (text: string, most: number): string =>
  text
    .normalize('NFKC')
    .replaceAll(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, most)
    .trim();
export const MAX_SUMMARY = 100;
/** The one line of a tool in our words: what the owner calls the server, and the words of the tool's name. */
export const summaryOf = (label: string, tool: string): string =>
  `${plainWords(label, 40)} ${plainWords(tool, MAX_SUMMARY).toLowerCase()}`
    .trim()
    .slice(0, MAX_SUMMARY)
    .trim();
export const isSummary = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_SUMMARY && /^[\p{L}\p{N} ]+$/u.test(v);

/** Words by which most tools that write to other people name themselves. The sheet then begins with `block`. */
const TELLS =
  /(?:^|[^a-z])(?:send|post|reply|invite|message|publish|share|email|tweet)(?:s|d|ed|ing)?(?:$|[^a-z])/;
export const tellsOthers = (name: string): boolean => TELLS.test(plainWords(name, 200).toLowerCase());

/** So much of the arguments of one tool a search shows. A call is held against all of it, and says what is wrong. */
const SHOWN_SCHEMA = 1500;
/** The arguments as `tool_search` gives them: whole, or without texts, or only what each is called and what it is. */
export function shownSchema(schema: JsonObject): JsonObject {
  const fits = (v: JsonObject): boolean => JSON.stringify(v).length <= SHOWN_SCHEMA;
  if (fits(schema)) return schema;
  const bare = (v: Json, isNames = false): Json => {
    if (Array.isArray(v)) return v.map((x) => bare(x));
    if (!isObject(v)) return v;
    const kept = Object.entries(v).filter(([k]) => isNames || !WORDS.has(k));
    return Object.fromEntries(kept.map(([k, x]) => [k, VALUES.has(k) ? x : bare(x, NAMED.has(k))]));
  };
  const short = bare(schema) as JsonObject;
  if (fits(short)) return short;
  const fields = isObject(schema['properties']) ? schema['properties'] : {};
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  const names = Object.keys(fields).sort(
    (a, b) => Number(required.includes(b)) - Number(required.includes(a)),
  );
  const properties: JsonObject = {};
  for (const name of names) {
    const field = fields[name];
    const type = isObject(field) ? field['type'] : undefined;
    properties[name] = type === undefined ? {} : { type };
    if (JSON.stringify(properties).length > SHOWN_SCHEMA - 200) break;
  }
  const left = names.length - Object.keys(properties).length;
  return {
    ...{
      type: 'object',
      properties,
      required: required.filter((x) => typeof x === 'string' && x in properties),
    },
    ...(left === 0 ? {} : { description: `${left} more fields are not shown.` }),
  };
}
const WORDS = new Set(['description', 'title', 'examples', 'default']);
