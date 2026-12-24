import type { Json, JsonObject } from '@xinu/proto';
import views from '@xinu/proto/views.json' with { type: 'json' };
import type { Report } from './report.ts';
import { cleaned } from './words.ts';

/** One node of `proto/schema/views.json`, as far as it is read here. */
export interface Node {
  $ref?: string;
  description?: string;
  type?: string;
  enum?: string[];
  const?: string | number;
  pattern?: string;
  properties?: Record<string, Node>;
  required?: string[];
  items?: Node;
  anyOf?: Node[];
  oneOf?: Node[];
  maxLength?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  'x-json'?: boolean;
  /** An item of a list that may be null. */
  'x-nullable'?: boolean;
  'x-exactlyOne'?: string[];
}

const DEFS = views.$defs as unknown as Record<string, Node>;
/** The types of other files that a view uses. */
const SHARED: Record<string, Node> = {
  Sha256: {
    type: 'string',
    pattern: '^[0-9a-f]{64}$',
    description: 'the id of a file you made or were given',
  },
  Millis: { type: 'integer', minimum: 0 },
  ViewId: { type: 'string' },
};

export const refOf = (n: Node): string | undefined => n.$ref?.slice(n.$ref.lastIndexOf('/') + 1);

export function nodeOf(name: string): Node {
  const found = DEFS[name] ?? SHARED[name];
  if (found === undefined) throw new Error(`the schema of a view has no ${name}`);
  return found;
}

/** The node itself, with what stands where it is used laid over what it refers to. */
export function resolved(n: Node): Node {
  const name = refOf(n);
  return name === undefined ? n : { ...resolved(nodeOf(name)), ...omitRef(n) };
}
const omitRef = (n: Node): Node => Object.fromEntries(Object.entries(n).filter(([k]) => k !== '$ref'));

/** Each kind of block with the name of its schema. */
export const KINDS: ReadonlyMap<string, string> = new Map(
  (nodeOf('Block').oneOf ?? []).map((n) => {
    const name = refOf(n) ?? '';
    return [String(nodeOf(name).properties?.['type']?.const), name];
  }),
);

/** What a bot may send. A part that was left out is written by code. */
export const OFFERED: readonly string[] = [...KINDS.keys()].filter((k) => k !== 'left_out');

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Words other kits use for a kind, for the hint of a fault. */
const OTHER_NAMES: Record<string, string> = {
  ...{ metric: 'stat', kpi: 'stat', number: 'stat', meter: 'stat', ring: 'stat', countdown: 'stat' },
  ...{ markdown: 'text', paragraph: 'text', heading: 'section', header: 'section', note: 'text' },
  ...{ image: 'media', picture: 'media', gallery: 'media', graph: 'chart', bar: 'chart', line: 'chart' },
  ...{ checklist: 'list', todo: 'list', rows: 'list', grid: 'table', kanban: 'board', schedule: 'timeline' },
  ...{
    input: 'field',
    select: 'picker',
    dropdown: 'picker',
    chips: 'choice',
    quiz: 'choice',
    group: 'section',
  },
  ...{ row: 'columns', carousel: 'strip', bracket: 'tree', floorplan: 'drawing', warning: 'text' },
};

/** Words of other kits for a field of a block. */
const OTHER_FIELDS: Record<string, string[]> = {
  ...{ name: ['title', 'label'], heading: ['title'], label: ['title'], title: ['label'], text: ['title'] },
  ...{ content: ['text'], body: ['text'], description: ['detail', 'note'], subtitle: ['detail', 'note'] },
  ...{ items: ['rows', 'events', 'options'], data: ['rows', 'series'], labels: ['x'], entries: ['rows'] },
  ...{ value: ['end', 'values'], amount: ['end', 'value'], right: ['end'], checked: ['done'], time: ['at'] },
  ...{ start: ['at', 'from'], date: ['at', 'day'], stop: ['until'], images: ['pictures'], id: ['key'] },
  ...{ highlight: ['pick'], selected: ['value', 'pick'], children: ['blocks'], legend: ['means'] },
};

const LOOK =
  /^(colou?rs?|fonts?|size|width|height|padding|margin|align(ment)?|style|styles|icon|background|theme|layout|position|bold|italic|weight|css|class(name)?|html|x|y)$/i;

const plainName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** How many letters two words differ in, up to 3. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2 || a.length > 60) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, x] of [...a].entries()) {
    const next = [i + 1];
    for (const [j, y] of [...b].entries())
      next.push(Math.min((row[j + 1] ?? 9) + 1, (next[j] ?? 9) + 1, (row[j] ?? 9) + (x === y ? 0 : 1)));
    row = next;
  }
  return Math.min(3, row.at(-1) ?? 3);
}

export function nearest(word: string, all: readonly string[]): string | undefined {
  const asked = plainName(word);
  const exact = all.find((a) => plainName(a) === asked);
  if (exact !== undefined) return exact;
  const [best] = all
    .map((a) => ({ a, d: distance(asked, plainName(a)) }))
    .filter(({ d }) => d <= (asked.length < 5 ? 1 : 2))
    .sort((p, q) => p.d - q.d);
  return best?.a;
}

/** Lists that are cut by code after the rules have run; every other limit is the bot's to keep. */
const CUT_LATER = new Set(['rows', 'events', 'blocks']);
/** Fields whose text is cut when it is over its limit. The rest would say something else when cut. */
const CUT_TEXT = new Set([
  'title',
  'label',
  'detail',
  'text',
  'caption',
  'alt',
  'placeholder',
  'leg',
  'group',
]);
/** Names that are matched letter for letter. */
const NAMES = new Set([
  'id',
  'block',
  'blocks',
  'action',
  'lead',
  'key',
  'field',
  'control',
  'to',
  'range',
  'blob',
]);

export function shortened(text: string, max: number): string {
  const cut = text.slice(0, max - 1);
  const word = cut.lastIndexOf(' ');
  // Never half of a character that is two units long.
  return `${(word > max / 2 ? cut.slice(0, word) : cut).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}

const kindOf = (v: Json): string =>
  v === null ? 'nothing' : Array.isArray(v) ? 'a list' : isObject(v) ? 'an object' : `a ${typeof v}`;
const KIND_WORDS: Record<string, string> = {
  ...{ string: 'a text', number: 'a number', integer: 'a whole number', boolean: 'true or false' },
  ...{ array: 'a list', object: 'an object' },
};

const at = (path: string, key: string): string => (path === '' ? key : `${path}.${key}`);
/** "rows[2].end" is of the field `end`, "values[4]" of `values`. */
const lastKey = (path: string): string => path.slice(path.lastIndexOf('.') + 1).split('[', 1)[0] ?? '';

/**
 * Reads a value as the schema says. What has one right reading is mended ("12" for a number, "Bars" for `bars`); every
 * other difference is a fault with its path and one sentence that says how to put it right. Undefined after a fault.
 */
export function readAs(node: Node, value: Json, path: string, report: Report): Json | undefined {
  const n = resolved(node);
  if (n.oneOf !== undefined) return readBlock(value, path, report);
  if (n.anyOf !== undefined) return readEither(n.anyOf, value, path, report);
  if (n['x-json'] === true) return readFree(value, path, report);
  if (n.const !== undefined) return n.const;
  if (n.type === 'object') return readObject(n, value, path, report);
  if (n.type === 'array') return readList(n, value, path, report);
  if (n.type === 'string') return readText(n, value, path, report);
  if (n.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return report.mended(path, 'read_as', value === 'true');
    return wrong(n, value, path, report);
  }
  return readNumber(n, value, path, report);
}

const wrong = (n: Node, value: Json, path: string, report: Report): undefined =>
  report.fault(
    path,
    'wrong_type',
    `it is ${kindOf(value)} and must be ${KIND_WORDS[n.type ?? ''] ?? n.type ?? ''}`,
  );

function readNumber(n: Node, value: Json, path: string, report: Report): number | undefined {
  let read = value;
  if (typeof value === 'string' && /^[+-]?\d+(\.\d+)?$/.test(value.trim()))
    read = report.mended(path, 'read_as', Number(value));
  if (typeof read !== 'number' || (n.type === 'integer' && !Number.isSafeInteger(read)))
    return wrong(n, value, path, report);
  const { minimum = -Infinity, maximum = Infinity } = n;
  if (read >= minimum && read <= maximum) return read;
  const limit = read < minimum ? `at least ${minimum}` : `at most ${maximum}`;
  return report.fault(path, 'out_of_range', `it must be ${limit}`);
}

function readText(n: Node, value: Json, path: string, report: Report): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return wrong(n, value, path, report);
  const key = lastKey(path);
  let text = typeof value === 'number' ? report.mended(path, 'read_as', String(value)) : value;
  if (n.enum !== undefined) {
    if (n.enum.includes(text)) return text;
    const same = n.enum.find((e) => plainName(e) === plainName(text));
    if (same !== undefined) return report.mended(path, 'read_as', same);
    const near = nearest(text, n.enum);
    const hint = near === undefined ? '' : ` Did you mean ${near}?`;
    return report.fault(path, 'not_one_of', `it must be one of ${n.enum.join(', ')}.${hint}`);
  }
  if (!NAMES.has(key)) {
    const read = cleaned(text, key === 'text' || key === 'value' || key === 'why');
    if (read === null)
      return report.fault(path, 'markup', 'it holds a script, a frame or a picture; send plain text');
    if (read !== text) text = report.mended(path, 'plain_text', read);
  }
  if (n.pattern !== undefined && !new RegExp(n.pattern).test(text))
    return report.fault(path, 'bad_form', `it must be ${n.description ?? 'of the form in the schema'}`);
  const max = n.maxLength ?? Infinity;
  if (text.length <= max) return text;
  if (CUT_TEXT.has(key)) return report.mended(path, 'cut_text', shortened(text, max));
  return report.fault(path, 'too_long', `it has ${text.length} characters and may have ${max}`);
}

function readList(n: Node, value: Json, path: string, report: Report): Json[] | undefined {
  const item = n.items ?? {};
  let list = value;
  if (typeof value === 'string' && resolved(item).type === 'string')
    list = report.mended(path, 'read_as', [value]);
  if (!Array.isArray(list)) return wrong(n, value, path, report);
  const max = n.maxItems ?? Infinity;
  if (list.length > max && !CUT_LATER.has(lastKey(path)))
    return report.fault(
      path,
      'too_many',
      `it has ${list.length} parts and may have ${max}; send the ones that matter`,
    );
  const gaps = item['x-nullable'] === true;
  const read = list.map((v, i) => (gaps && v === null ? v : readAs(item, v, `${path}[${i}]`, report)));
  return read.every((v) => v !== undefined) ? read : undefined;
}

function readEither(members: Node[], value: Json, path: string, report: Report): Json | undefined {
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  const found = members.map(resolved).find((m) => m.type === type);
  if (found !== undefined) return readAs(found, value, path, report);
  const words = members.map((m) => {
    const { type: t = '' } = resolved(m);
    return t === 'object' ? 'a rule such as {"rule":"count","of":"id of a block"}' : KIND_WORDS[t];
  });
  return report.fault(path, 'wrong_type', `it is ${kindOf(value)} and must be ${words.join(' or ')}`);
}

/** Cells: any names, each with one plain value. */
function readFree(value: Json, path: string, report: Report): JsonObject | undefined {
  if (!isObject(value)) return wrong({ type: 'object' }, value, path, report);
  const read = Object.entries(value).map(([k, v]): [string, Json | undefined] => {
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return [k, v];
    if (typeof v === 'string')
      return [k, readText({ type: 'string', maxLength: 2000 }, v, at(path, k), report)];
    if (lastKey(path) !== 'cells') return [k, v];
    return [k, wrong({ type: 'string' }, v, at(path, k), report)];
  });
  return read.every(([, v]) => v !== undefined) ? (Object.fromEntries(read) as JsonObject) : undefined;
}

function readBlock(value: Json, path: string, report: Report): Json | undefined {
  if (!isObject(value)) return wrong({ type: 'object' }, value, path, report);
  const { type } = value;
  const name = typeof type === 'string' ? KINDS.get(type) : undefined;
  const { text } = value;
  const most = nodeOf('ProseBlock').properties?.['text']?.maxLength ?? Infinity;
  if (value['kind'] === 'warning' && typeof text === 'string' && text.length > most)
    return report.fault(at(path, 'text'), 'too_long', `a warning is never cut; say it in ${most} characters`);
  if (name !== undefined) return readObject(nodeOf(name), value, path, report);
  const word = typeof type === 'string' ? type.slice(0, 40) : '';
  const near = OTHER_NAMES[plainName(word)] ?? nearest(word, OFFERED);
  const hint = near === undefined ? '' : ` Did you mean ${near}?`;
  const says =
    word === '' ? 'a block needs a `type`' : `there is no block of the type ${JSON.stringify(word)}`;
  return report.fault(at(path, 'type'), 'unknown_kind', `${says}.${hint} The types: ${OFFERED.join(', ')}`);
}

function readObject(n: Node, value: Json, path: string, report: Report): JsonObject | undefined {
  if (!isObject(value)) return wrong(n, value, path, report);
  const fields = n.properties ?? {};
  const required = n.required ?? [];
  const before = report.count;
  const read: JsonObject = {};
  for (const [key, v] of Object.entries(value)) {
    const field = fields[key];
    if (field === undefined) {
      unknownField(key, Object.keys(fields), value, path, report);
    } else if (v === null && !required.includes(key)) {
      report.mended(at(path, key), 'empty_field', null);
    } else {
      const found = readAs(field, v, at(path, key), report);
      if (found !== undefined) read[key] = found;
    }
  }
  for (const key of required) {
    if (key in value) continue;
    const { description } = fields[key] ?? {};
    report.fault(
      at(path, key),
      'missing',
      `it is missing${description === undefined ? '' : `: ${description}`}`,
    );
  }
  const choice = n['x-exactlyOne'];
  if (choice !== undefined && choice.filter((c) => c in value).length !== 1)
    report.fault(path, 'missing', `it needs exactly one of ${choice.join(', ')}`);
  return report.count === before ? read : undefined;
}

function unknownField(key: string, known: string[], value: JsonObject, path: string, report: Report): void {
  const word = key.slice(0, 40);
  const free = known.filter((k) => !(k in value));
  if (LOOK.test(word) && nearest(word, free) === undefined) {
    report.fault(
      at(path, word),
      'unknown_field',
      'a view has no word for how it looks; the app draws it. Leave it out',
    );
    return;
  }
  const near = nearest(word, free) ?? OTHER_FIELDS[plainName(word)]?.find((k) => free.includes(k));
  const hint = near === undefined ? '' : ` Did you mean ${near}?`;
  report.fault(
    at(path, word),
    'unknown_field',
    `there is no such field.${hint} The fields: ${known.join(', ')}`,
  );
}
