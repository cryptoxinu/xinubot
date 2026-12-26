import { isDeepStrictEqual } from 'node:util';
import type { Block, Json, JsonObject, LeftOutBlock, View } from '@xinu/proto';
import { namesIn } from './accept.ts';
import { DRAWN, without } from './compose.ts';
import { isObject, nearest } from './form.ts';
import type { Report } from './report.ts';
import { ROWS_IN, holderOf, withRow, withoutRow } from './one-row.ts';
import { omit } from './rows.ts';
import { inWords } from './spoken.ts';

/** The operations that change a view in place (rule 20). They make a view as a bot might send it; the check then runs on the whole. */

const OPS = ['set', 'row', 'put_after', 'remove', 'title', 'lead', 'action'] as const;
type Op = (typeof OPS)[number];
const isOp = (v: unknown): v is Op => OPS.includes(v as Op);

/** For a fault: one change that is right. */
export const CHANGE_EXAMPLE: JsonObject = {
  id: 'vw_…',
  rev: 1,
  ops: [
    { op: 'set', block: { type: 'text', id: 'why', text: 'Two of the four fit the budget.' } },
    { op: 'row', block: 'pumps', row: { id: 'alto', cells: { price: 11200 } } },
    { op: 'put_after', after: 'why', block: { type: 'text', id: 'next', text: 'The visit is on Friday.' } },
    { op: 'remove', id: 'old' },
    { op: 'title', title: 'Heat pumps, two left' },
  ],
};
const MOST_OPS = 60;

/** `{op: 'set', block}` and `{set: block}` say the same. */
function read(given: Json): { op: Op; body: JsonObject } | undefined {
  if (!isObject(given)) return undefined;
  // `row` beside a `block` says that one row is meant, whichever way it is put.
  if ((given['op'] === undefined || given['op'] === 'set') && isObject(given['row']))
    return { op: 'row', body: omit(given, 'op') };
  if (isOp(given['op'])) return { op: given['op'], body: omit(given, 'op') };
  const op = 'op' in given ? undefined : OPS.find((o) => o in given);
  if (op === undefined) return undefined;
  const inner = given[op] ?? null;
  const rest = omit(given, op);
  if (isObject(inner)) return { op, body: { ...rest, ...inner } };
  const key = op === 'remove' ? 'id' : op;
  return { op, body: { ...rest, [key]: inner } };
}

/** The operations of a change, or undefined when it has none and asks to see the view again. */
export function opsOf(change: JsonObject): Json | undefined {
  if (change['ops'] !== undefined) return change['ops'];
  const one = omit(change, 'id', 'rev');
  return 'op' in one || OPS.some((o) => o in one) ? [one] : undefined;
}

export interface Changed {
  /** Not yet checked. */
  view: JsonObject;
  /** The blocks of which only a part was sent: the rest of them is as old as it was. */
  parts: ReadonlySet<string>;
}

/** The view that these operations make of a stored one, or undefined after a fault. */
export function changed(base: View, ops: Json, report: Report): Changed | undefined {
  const list = Array.isArray(ops) ? ops : [ops];
  if (list.length === 0 || list.length > MOST_OPS)
    return report.fault('ops', 'missing', `\`ops\` is a list of 1 to ${MOST_OPS} operations`);
  let view = asSent(base);
  const parts = new Set<string>();
  for (const [i, given] of list.entries()) {
    const path = `ops[${i}]`;
    const o = read(given);
    if (o === undefined) {
      report.fault(path, 'unknown_field', `an operation has \`op\`: ${OPS.join(', ')}`);
      continue;
    }
    const part = partOf(view, o);
    if (part !== undefined) parts.add(part.id);
    view = applied(view, o, path, report) ?? view;
  }
  return report.count > 0 ? undefined : { view: view as unknown as JsonObject, parts };
}

/** What holds the data of a block. */
const DATA = ['rows', 'events', 'values', 'value', 'series', 'stops', 'nodes', 'shapes', 'lanes', 'pictures'];
/** The block that an operation changes without sending all of its data. */
function partOf(view: View, { op, body }: { op: Op; body: JsonObject }): Block | undefined {
  if (op === 'row' || (op === 'remove' && 'row' in body)) return blockOfRow(view, body);
  if (op !== 'set') return undefined;
  const block = isObject(body['block']) ? body['block'] : body;
  const whole = typeof block['type'] === 'string' || DATA.some((k) => k in block);
  return whole ? undefined : view.blocks.find((b) => b.id === block['id']);
}
/** The block that an operation for one row is about: the one it names, else the only one with such a row. */
function blockOfRow(view: View, body: JsonObject): Block | undefined {
  const name = nameOfBlock(body);
  const row = isObject(body['row']) ? body['row']['id'] : (body['row'] ?? body['id']);
  return name === undefined ? holderOf(view, row) : view.blocks.find((b) => b.id === name);
}
function nameOfBlock({ block }: JsonObject): string | undefined {
  const id = isObject(block) ? block['id'] : block;
  return typeof id === 'string' ? id : undefined;
}

/** Without what code has said of it, as code says it again. That it is about play money, a bot can never take back. */
export function asSent(base: View): View {
  const { fixed = [], ...rest } = base;
  const kept = fixed.filter((f) => f.kind === 'paper').map(({ kind }) => ({ kind }));
  return { ...rest, ...(kept.length === 0 ? {} : { fixed: kept }) };
}

function applied(
  view: View,
  { op, body }: { op: Op; body: JsonObject },
  path: string,
  report: Report,
): View | undefined {
  switch (op) {
    case 'title':
    case 'lead': {
      const value = body[op] ?? body['value'] ?? (op === 'lead' ? body['id'] : undefined);
      if (typeof value !== 'string') return report.fault(path, 'missing', `\`${op}\` is missing`);
      if (op === 'title') return { ...view, title: value };
      return find(view, value, path, report) === undefined ? undefined : { ...view, lead: value };
    }
    case 'action': {
      const action = isObject(body['action']) ? body['action'] : body;
      const { id } = action;
      if (typeof id !== 'string') return report.fault(path, 'missing', 'an action needs its `id`');
      const all = (view.actions ?? []) as unknown as JsonObject[];
      const there = all.some((a) => a['id'] === id);
      const actions = there ? all.map((a) => (a['id'] === id ? { ...a, ...action } : a)) : [...all, action];
      return { ...view, actions } as unknown as View;
    }
    case 'row': {
      const block = rowsHolder(view, body, path, report);
      const row = isObject(body['row']) ? body['row'] : omit(body, 'block');
      return block && withRow(view, block, row, path, report);
    }
    case 'remove': {
      const { id, row } = body;
      if (row !== undefined) {
        const block = rowsHolder(view, body, path, report);
        const name = isObject(row) ? row['id'] : row;
        if (typeof name !== 'string') return report.fault(path, 'missing', '`row` is the id of a row');
        return block && withoutRow(view, block, name, path, report);
      }
      if (typeof id !== 'string') return report.fault(path, 'missing', '`id` of the block is missing');
      if (find(view, id, path, report) === undefined) return undefined;
      if (view.blocks.length === 1)
        return report.fault(path, 'missing', 'it is the only block; set it instead');
      return without(view, new Set([id]));
    }
    case 'set':
    case 'put_after':
      return withBlock(view, op, body, path, report);
  }
}

function rowsHolder(view: View, body: JsonObject, path: string, report: Report): Block | undefined {
  const name = nameOfBlock(body);
  if (name !== undefined) return find(view, name, path, report);
  return (
    blockOfRow(view, body) ??
    report.fault(path, 'missing', '`block` is missing: the id of the block that has the row')
  );
}

function withBlock(
  view: View,
  op: 'set' | 'put_after',
  body: JsonObject,
  path: string,
  report: Report,
): View | undefined {
  const given = isObject(body['block']) ? body['block'] : omit(body, 'after', 'block');
  const { id } = given;
  const old = view.blocks.find((b) => b.id === id);
  const block = old !== undefined && onlyItsWords(old, given) ? (old as unknown as JsonObject) : given;
  if (op === 'set' && old !== undefined) return replaced(view, old, whole(old, block));
  // A block that is new needs its type; without one it is a part of a block that is not there.
  if (typeof block['type'] !== 'string') {
    if (typeof id === 'string') return void find(view, id, path, report);
    return report.fault(path, 'missing', 'a block needs its `id` and its `type`');
  }
  const { after } = body;
  if (typeof after === 'string' && after !== '' && find(view, after, path, report) === undefined)
    return undefined;
  if (after !== undefined && after !== null && typeof after !== 'string')
    return report.fault(path, 'wrong_type', '`after` is the id of a block, or null for the first place');
  const first = op === 'put_after' && (after === null || after === '');
  // One that is there already moves.
  const rest = cleared(view, block, null);
  const at = first ? 0 : rest.blocks.findIndex((b) => b.id === after) + 1 || rest.blocks.length;
  const own = typeof id === 'string' ? id : freeId(rest, block['type']);
  const now = {
    ...rest,
    blocks: rest.blocks.toSpliced(at, 0, { ...block, id: own } as unknown as Block),
  };
  return typeof after === 'string' && after !== '' ? besideIt(now, after, own) : now;
}

/** Whether this is no more than the words in which a block is shown until it can be drawn: the block itself stays then. */
function onlyItsWords(old: Block, given: JsonObject): boolean {
  if (DRAWN.has(old.type)) return false;
  const words = inWords(old as unknown as JsonObject);
  return words !== undefined && plainly({ ...words, ...given }) === plainly(words);
}
/** What a block says, without the ids and the empty fields, whatever the order of its fields. */
const plainly = (v: JsonObject): string =>
  JSON.stringify(v, (key, x: unknown) => {
    if (key === 'id' || x === null || x === '' || x === false) return undefined;
    return isObject(x) ? Object.fromEntries(Object.entries(x).toSorted(([a], [b]) => (a < b ? -1 : 1))) : x;
  });

/** A block without its type changes only the fields it names. */
function whole(old: Block, block: JsonObject): JsonObject {
  if (typeof block['type'] === 'string') return block;
  const fresh = [ROWS_IN[old.type] ?? 'values', 'values'].some((k) => k in block);
  const kept = old.type === 'calendar' ? withoutDrawn(old, block) : old;
  // The line about what was cut was said of the rows before.
  return { ...(fresh ? omit(kept as { more?: string }, 'more') : kept), ...block };
}

/** A calendar that gets other events or rows, without the dots and the tints that code drew from those before. */
function withoutDrawn(old: Extract<Block, { type: 'calendar' }>, block: JsonObject): Block {
  if (!('events' in block) && !('rows' in block)) return old;
  const ofRows = old.rows !== undefined;
  if (!ofRows && (old.events ?? []).length === 0) return old;
  return ofRows && old.field !== undefined ? omit(old, 'marks', 'values') : omit(old, 'marks');
}

function replaced(view: View, old: Block, block: JsonObject): View {
  const rest = cleared(view, block, old.id);
  return { ...rest, blocks: rest.blocks.map((b) => (b === old ? (block as unknown as Block) : b)) };
}

/** Without the blocks that come again, as itself or written inside it. `keep` holds its place. */
function cleared(view: View, block: JsonObject, keep: string | null): View {
  const again = new Set(namesIn(block, 0).filter((id) => id !== keep));
  return again.size === 0 ? view : { ...view, blocks: view.blocks.filter((b) => !again.has(b.id)) };
}

const freeId = (view: View, type: string): string => {
  const used = new Set(view.blocks.map((b) => b.id));
  let n = 1;
  while (used.has(`${type}${n}`)) n++;
  return `${type}${n}`;
};

/** In the layout that names the block before it, a new one stands behind it too. */
function besideIt(view: View, after: string, id: string): View {
  const put = (list: string[]): string[] => {
    const rest = list.filter((x) => x !== id);
    const at = rest.indexOf(after);
    return at < 0 ? rest : rest.toSpliced(at + 1, 0, id);
  };
  const blocks = view.blocks.map((b): Block => {
    if (b.id === id) return b;
    if (b.type === 'section' || b.type === 'columns' || b.type === 'strip')
      return { ...b, blocks: put(b.blocks) };
    return b.type === 'tabs' ? { ...b, tabs: b.tabs.map((t) => ({ ...t, blocks: put(t.blocks) })) } : b;
  });
  return { ...view, blocks };
}

function find(view: View, id: string, path: string, report: Report): Block | undefined {
  const block = view.blocks.find((b) => b.id === id);
  if (block !== undefined) return block;
  const ids = view.blocks.map((b) => b.id);
  const near = nearest(id, ids);
  const hint = near === undefined ? `it has ${ids.join(', ')}` : `did you mean ${near}?`;
  return report.fault(path, 'no_such_block', `the view has no block ${JSON.stringify(id)}; ${hint}`);
}

/** The parts of a stored view that code left out, by id. They stay until the bot sets them again. */
export const standsOut = (view: View): ReadonlyMap<string, LeftOutBlock> =>
  new Map(view.blocks.flatMap((b) => (b.type === 'left_out' ? [[b.id, b]] : [])));

/** What moved between two revisions: the ids for an open app, and one line for the list of versions. */
export function difference(before: View, after: View): { blocks: string[]; line: string } {
  const [old, now] = [byId(before), byId(after)];
  const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);
  const fresh = after.blocks.filter((b) => !old.has(b.id));
  const other = after.blocks.filter((b) => old.has(b.id) && differs(old.get(b.id), b));
  const gone = before.blocks.filter((b) => !now.has(b.id));
  const said = (what: string, names: string[]): string[] => {
    if (names.length === 0) return [];
    const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
    return [`${what}: ${names.slice(0, 3).join(', ')}${more}.`];
  };
  const head = [
    ...(before.title === after.title ? [] : ['the title']),
    ...(before.lead === after.lead ? [] : ['what leads']),
    ...(differs(before.actions, after.actions) ? ['what you can do'] : []),
  ];
  const line = [
    ...said('New', fresh.map(nameOf)),
    ...said('Changed', [...other.map(nameOf), ...head]),
    ...said('Gone', gone.map(nameOf)),
  ].join(' ');
  return { blocks: [...fresh, ...other, ...gone].map((b) => b.id), line: line.slice(0, 400) };
}
const byId = (v: View): Map<string, Block> => new Map(v.blocks.map((b) => [b.id, b]));

const PLAIN: Partial<Record<Block['type'], string>> = {
  ...{ text: 'the text', stat: 'the number', chart: 'the chart', button: 'a button', section: 'a section' },
  ...{ list: 'the list', table: 'the table', timeline: 'the plan', calendar: 'the days', left_out: 'a part' },
};
function nameOf(b: Block): string {
  const name = 'title' in b ? b.title : 'label' in b ? b.label : undefined;
  return name === undefined || name === '' ? (PLAIN[b.type] ?? 'a part') : `“${name}”`;
}

/** The same but for its revision and its time. A second check may write the same parts in another order. */
export const sameView = (a: View, b: View): boolean =>
  isDeepStrictEqual(plain(omit(a, 'rev', 'asOf')), plain(omit(b, 'rev', 'asOf')));
/** As it would be stored: what is undefined is not there. */
const plain = (v: object): unknown => JSON.parse(JSON.stringify(v));

const NO_DATA = ['text', 'button', 'section', 'columns', 'tabs', 'strip', 'left_out'];
/**
 * Whether every part with data in it is new: only then is the whole as old as this change, else as the oldest part.
 * A block of which only one row or its heading was sent holds what is as old as before.
 */
export const allFresh = (before: View, after: View, parts: ReadonlySet<string>): boolean =>
  after.blocks
    .filter((b) => !NO_DATA.includes(b.type))
    .every((b) => !parts.has(b.id) && JSON.stringify(b) !== JSON.stringify(byId(before).get(b.id)));
