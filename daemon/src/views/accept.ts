import type { Json, JsonObject } from '@xinu/proto';
import { KINDS, isObject, nodeOf } from './form.ts';
import type { Report } from './report.ts';
import { Names } from './names.ts';
import { ROW_FIELDS } from './one-row.ts';
import { omit, textOf } from './rows.ts';

/**
 * The shorter ways a bot may write a view (CHANGES 390). Each has one meaning, so that a weak model is not sent back
 * for a missing id or for a block that stands inside its section instead of beside it.
 */
export function accepted(
  raw: Json,
  ids: { id: string; rev: number },
  report: Report,
): JsonObject | undefined {
  let given = raw;
  if (typeof given === 'string') {
    try {
      given = JSON.parse(given) as Json;
    } catch {
      return report.fault('', 'wrong_type', 'a view is an object, not a text');
    }
  }
  if (isObject(given) && isObject(given['view'])) given = given['view'];
  if (!isObject(given))
    return report.fault('', 'wrong_type', 'a view is an object with `title` and `blocks`');
  given = new Names(given, report).view(given);
  // Who it is, which version, how old it is, whether it is the simple form and which part composes it are for code to say.
  const out: JsonObject = {
    v: 1,
    ...ids,
    ...omit(given, 'v', 'id', 'rev', 'asOf', 'simple', 'ready', 'free', 'sketch'),
  };
  if (Array.isArray(out['lead'])) out['lead'] = report.mended('lead', 'lead', out['lead'][0] ?? null);
  if (Array.isArray(out['actions']))
    out['actions'] = out['actions'].map((a, i) => withId(a, `action${i + 1}`));
  if (!Array.isArray(out['blocks'])) return out;
  const blocks = new Blocks(report);
  out['blocks'] = blocks.all(out['blocks']);
  const { names } = blocks;
  if (typeof out['lead'] === 'string') out['lead'] = names.get(out['lead']) ?? out['lead'];
  if (out['actions'] !== undefined) out['actions'] = renamed(out['actions'], names);
  return out;
}

const withId = (v: Json, id: string): Json => (isObject(v) && !('id' in v) ? { id, ...v } : v);
const titled = (v: Json): Json => (typeof v === 'string' || typeof v === 'number' ? { title: String(v) } : v);
const mapped = (v: Json | undefined, to: (x: Json) => Json): Json | undefined =>
  Array.isArray(v) ? v.map(to) : v;

const { maxLength: ID_LENGTH = 40 } = nodeOf('BlockId');

/** Gives every block its id and puts the blocks that stand inside a layout beside it. */
class Blocks {
  readonly #report: Report;
  readonly #used = new Set<string>();
  readonly names = new Map<string, string>();
  readonly #out: Json[] = [];

  constructor(report: Report) {
    this.#report = report;
  }

  all(blocks: Json[]): Json[] {
    for (const id of blocks.flatMap((b) => namesIn(b, 0))) this.#used.add(id);
    for (const b of blocks) this.#add(b, 0);
    return this.names.size === 0 ? this.#out : this.#out.map((b) => renamed(b, this.names));
  }

  /** Puts a block, and what stands inside it, on the list; gives back its id. */
  #add(b: Json, depth: number): string {
    if (!isObject(b)) {
      this.#out.push(b);
      return '';
    }
    const id = this.#idOf(b);
    const place = this.#out.push(null) - 1;
    const inside = (list: Json | undefined): Json | undefined =>
      mapped(list, (x) => {
        if (!isObject(x) || depth > 3) return x;
        const lifted = this.#add(x, depth + 1);
        return this.#report.mended(`blocks.${id}.blocks`, 'lifted', lifted);
      });
    const parts: JsonObject = {};
    if (Array.isArray(b['blocks'])) parts['blocks'] = inside(b['blocks']) ?? null;
    if (Array.isArray(b['tabs']))
      parts['tabs'] = b['tabs'].map((t) =>
        isObject(t) && Array.isArray(t['blocks']) ? { ...t, blocks: inside(t['blocks']) ?? null } : t,
      );
    this.#out[place] = { ...plainer({ ...b, ...parts }), id };
    return id;
  }

  #idOf(b: JsonObject): string {
    const asked = b['id'];
    if (typeof asked === 'string' && asked.trim() !== '') {
      // A dot parts a block from its field, and a colon a block from its state.
      const id = asked
        .trim()
        .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_')
        .slice(0, ID_LENGTH);
      if (id !== asked) this.names.set(asked, id);
      return id;
    }
    const type = typeof b['type'] === 'string' && KINDS.has(b['type']) ? b['type'] : 'part';
    let n = 1;
    while (this.#used.has(`${type}${n}`)) n++;
    this.#used.add(`${type}${n}`);
    return `${type}${n}`;
  }
}

/** The ids of a block and of every block written inside it. */
export function namesIn(b: Json, depth: number): string[] {
  if (!isObject(b) || depth > 4) return [];
  const inside = [
    b['blocks'],
    ...(Array.isArray(b['tabs']) ? b['tabs'].map((t) => isObject(t) && t['blocks']) : []),
  ];
  const own = typeof b['id'] === 'string' ? [b['id']] : [];
  return [
    ...own,
    ...inside.flatMap((l) => (Array.isArray(l) ? l.flatMap((x) => namesIn(x, depth + 1)) : [])),
  ];
}

const POINTERS = ['block', 'rows', 'range', 'control', 'blocks'];
/** The same block with the new names of others wherever it points at them. */
function renamed(v: Json, names: ReadonlyMap<string, string>): Json {
  if (Array.isArray(v)) return v.map((x) => renamed(x, names));
  if (!isObject(v)) return v;
  const name = (x: Json): Json => (typeof x === 'string' ? (names.get(x) ?? x) : renamed(x, names));
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      if (!POINTERS.includes(k)) return [k, renamed(x, names)];
      return [k, Array.isArray(x) ? x.map(name) : name(x)];
    }),
  );
}

/** One block with the short forms of its parts written out. */
function plainer(b: JsonObject): JsonObject {
  const out: JsonObject = withRefs(b) as JsonObject;
  const put = (key: string, v: Json | undefined): void => {
    if (v !== undefined) out[key] = v;
  };
  switch (textOf(b['type'])) {
    case 'text':
      return withStrong(out);
    case 'list':
      put('rows', mapped(out['rows'], titled));
      return out;
    case 'choice':
    case 'picker':
      put('options', mapped(out['options'], titled));
      return out;
    case 'tabs':
      put('tabs', mapped(out['tabs'], titled));
      return out;
    case 'media':
      put(
        'pictures',
        mapped(out['pictures'], (p) => (typeof p === 'string' ? { blob: p } : p)),
      );
      return out;
    case 'board': {
      const lane = (l: Json): Json =>
        isObject(l) && Array.isArray(l['tokens']) ? { ...l, tokens: l['tokens'].map(titled) } : l;
      put('lanes', mapped(out['lanes'], lane));
      return out;
    }
    case 'table':
      return withCells(out);
    default:
      return out;
  }
}

/** "**Why these.** You said ..." is a sentence that stands out and the text after it. */
function withStrong(b: JsonObject): JsonObject {
  const { text } = b;
  if (typeof text !== 'string' || 'strong' in b) return b;
  const [, strong, rest] = /^\s*\*\*([^*\n]{1,200})\*\*\s+(\S[\s\S]*)$/.exec(text) ?? [];
  return strong === undefined || rest === undefined ? b : { ...b, strong, text: rest };
}

/** Columns may be names, and a row may be a list of its cells or hold them beside its own fields. */
function withCells(b: JsonObject): JsonObject {
  const columns = mapped(b['columns'], (c) => (typeof c === 'string' ? { key: c, title: c } : c));
  if (!Array.isArray(columns)) return b;
  const keys = columns.map((c) => (isObject(c) && typeof c['key'] === 'string' ? c['key'] : ''));
  const row = (r: Json): Json => {
    if (Array.isArray(r) && r.length <= keys.length)
      return { cells: Object.fromEntries(r.map((v, i) => [keys[i] ?? '', v])) };
    if (!isObject(r) || 'cells' in r) return r;
    // A column named after a field of the row takes what stands there, except what marks the row itself.
    const isCell = ([k]: [string, Json]): boolean =>
      keys.includes(k) && (!ROW_FIELDS.includes(k) || ['group', 'tag', 'state', 'action'].includes(k));
    const all = Object.entries(r);
    const cells = all.filter(isCell);
    if (cells.length === 0) return r;
    return { ...Object.fromEntries(all.filter((e) => !isCell(e))), cells: Object.fromEntries(cells) };
  };
  const rows = mapped(b['rows'], row);
  return { ...b, columns, ...(rows === undefined ? {} : { rows }) };
}

/** `of: "five.worth"` is the field `worth` of the rows of `five`. */
function withRefs(v: Json): Json {
  if (Array.isArray(v)) return v.map(withRefs);
  if (!isObject(v)) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      if (k !== 'of' || typeof x !== 'string' || !('rule' in v)) return [k, withRefs(x)];
      const dot = x.indexOf('.');
      return [k, dot < 0 ? { block: x } : { block: x.slice(0, dot), field: x.slice(dot + 1) }];
    }),
  );
}
