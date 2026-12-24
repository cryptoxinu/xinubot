import type { Json, JsonObject, View } from '@xinu/proto';
import { DRAWN, without } from './compose.ts';
import picks from './examples/1-picks.json' with { type: 'json' };
import today from './examples/2-today.json' with { type: 'json' };
import headaches from './examples/3-headaches.json' with { type: 'json' };
import lisbon from './examples/4-lisbon.json' with { type: 'json' };
import tablePlan from './examples/5-table-plan.json' with { type: 'json' };
import pizza from './examples/6-pizza.json' with { type: 'json' };
import sourdough from './examples/7-sourdough.json' with { type: 'json' };
import heatPumps from './examples/8-heat-pumps.json' with { type: 'json' };
import { KINDS, type Node, OFFERED, nodeOf, refOf } from './form.ts';
import { type Fault, blockOf } from './report.ts';
import { ACTION, SNIPPETS } from './snippets.ts';

/** What the operation `help` says, and the lesson that goes back with a fault (R-407). Nothing here asks a model. */

export interface Example {
  wish: string;
  /** Other words for what it is about. */
  words: string[];
  view: JsonObject;
}
export const EXAMPLES: readonly Example[] = [
  ...[picks, today, headaches, lisbon, tablePlan, pizza, sourdough, heatPumps].map((e) => e as Example),
];

/** The names of types that stand for a plain word, and what they are called to a bot. */
const PLAIN: Record<string, string> = {
  ...{ BlockId: 'id of a block', ViewActionId: 'id of an action', RowId: 'text', ViewId: 'text' },
  ...{ Scalar: 'text or number or true/false', Sha256: 'id of a file', Millis: 'number' },
};
const WORDS: Record<string, string> = { string: 'text', integer: 'whole number', boolean: 'true/false' };
/** What code writes into a view. A bot that is not told of it does not send it. */
const OURS = /by code\b/;
const OUR_FIELDS: Record<string, readonly string[]> = {
  Worked: ['result', 'total', 'missing'],
  View: ['v', 'id', 'rev'],
};

function wordOf(n: Node, used: Set<string>): string {
  const name = refOf(n);
  if (name !== undefined) {
    const plain = PLAIN[name];
    if (plain !== undefined) return plain;
    const node = nodeOf(name);
    if (node.enum === undefined) used.add(name);
    return node.enum === undefined ? name : wordOf(node, used);
  }
  if (n.enum !== undefined) return n.enum.map((e) => `"${e}"`).join('|');
  if (n.const !== undefined) return JSON.stringify(n.const);
  if (n['x-json'] === true) return '{name: value}';
  if (n.type === 'array')
    return `[${wordOf(n.items ?? {}, used)}]${n.maxItems === undefined ? '' : ` up to ${n.maxItems}`}`;
  const either = n.anyOf ?? n.oneOf;
  if (either !== undefined) return either.map((m) => wordOf(m, used)).join(' or ');
  const range = n.minimum === undefined || n.maximum === undefined ? '' : ` ${n.minimum}..${n.maximum}`;
  return `${WORDS[n.type ?? ''] ?? n.type ?? 'any'}${range}${n['x-nullable'] === true ? ' or null' : ''}`;
}

/** One type in lines: `name? type: what it is`. A `?` marks a field that may be left away. */
function linesOf(name: string, used: Set<string>): string {
  const n = nodeOf(name);
  if (n.properties === undefined) return `${name}: ${wordOf(n, used)}`;
  const required = n.required ?? [];
  const fields = Object.entries(n.properties)
    .filter(([k, f]) => !OURS.test(f.description ?? '') && !(OUR_FIELDS[name] ?? []).includes(k))
    .map(([k, f]) => {
      const said = f.description === undefined ? '' : ` - ${f.description}`;
      return `  ${k}${required.includes(k) ? '' : '?'} ${wordOf(f, used)}${said}`;
    });
  return [`${name}: ${n.description ?? ''}`.trim(), ...fields].join('\n');
}

/** The fields of these blocks and of every type inside them, each type once. */
export function schemaText(names: readonly string[]): string {
  const used = new Set(names);
  // What is met on the way joins the end of the set, and a set is walked to its end.
  return [...walk(used)].join('\n');
}
function* walk(used: Set<string>): Generator<string> {
  for (const name of used) yield linesOf(name, used);
}

/** The eight without what the apps do not draw yet. One whose lead is such a part teaches nothing today. */
export function offered(drawn: ReadonlySet<string> = DRAWN): Example[] {
  return EXAMPLES.flatMap((e) => {
    const view = e.view as unknown as View;
    const not = new Set(view.blocks.filter((b) => !drawn.has(b.type)).map((b) => b.id));
    if (view.lead !== undefined && not.has(view.lead)) return [];
    return [{ ...e, view: (not.size === 0 ? view : without(view, not)) as unknown as JsonObject }];
  });
}

const SMALL = new Set(
  'a an and are as at be by do for from how i in is it me my of on or our please show that the this to us we what when where with you your'.split(
    ' ',
  ),
);
/** The words of a text without the small ones and without their endings, so that "comparing" meets "compare". */
const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => !SMALL.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(?:ings?|ed|es|e|s)$/, '') : w.replace(/s$/, '')));

const kindsIn = (e: Example): string[] =>
  (e.view['blocks'] as JsonObject[]).flatMap((b) => (typeof b['type'] === 'string' ? [b['type']] : []));

/** The two examples that have most in common with a wish and the blocks named. */
export function nearestTwo(words: string, blocks: readonly string[], all: readonly Example[]): Example[] {
  const asked = new Set(wordsOf(words));
  const score = (e: Example): number => {
    const wish = new Set(wordsOf(e.wish));
    const about = new Set(wordsOf(e.words.join(' ')));
    const said = [...asked].reduce((n, w) => n + (wish.has(w) ? 3 : about.has(w) ? 2 : 0), 0);
    const kinds = kindsIn(e);
    return said + blocks.filter((b) => kinds.includes(b)).length;
  };
  return all
    .map((e) => ({ e, n: score(e) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 2)
    .map(({ e }) => e);
}

const schemaNames = (blocks: readonly string[]): string[] => blocks.flatMap((b) => KINDS.get(b) ?? []);

const exampleText = (e: Example): string => `For "${e.wish}":\n${JSON.stringify(e.view)}`;

/** Lines of the guide for a block that no app draws yet are left away. */
export const guideText = (guide: string, drawn: ReadonlySet<string> = DRAWN): string =>
  guide
    .split('\n')
    .filter((line) => {
      const kind = /^- (\w+):/.exec(line)?.[1];
      return kind === undefined || drawn.has(kind);
    })
    .join('\n')
    .trim();

/** At most so many blocks with all their fields in one answer. */
const MOST_BLOCKS = 4;

/** The answer to `help`: the guide without words, else the fields of the blocks named in them and two examples. */
export function help(
  guide: string,
  o: { words?: string; blocks?: readonly string[] },
  drawn: ReadonlySet<string> = DRAWN,
): string {
  const words = o.words ?? '';
  const known = OFFERED.filter((k) => drawn.has(k));
  const said = (words.toLowerCase().match(/[a-z]+/g) ?? []).map((w) => w.replace(/s$/, ''));
  const named = known.filter((k) => o.blocks?.includes(k) === true || said.includes(k.replace(/s$/, '')));
  if (words.trim() === '' && named.length === 0) return guideText(guide, drawn);
  const shown = named.slice(0, MOST_BLOCKS);
  const more = named.slice(MOST_BLOCKS);
  return [
    ...(shown.length === 0 ? [] : [schemaText(schemaNames(shown))]),
    ...(more.length === 0 ? [] : [`Ask again for ${more.join(', ')}.`]),
    ...nearestTwo(words, named, offered(drawn)).map(exampleText),
  ].join('\n\n');
}

export interface Lesson extends Fault {
  /** The fields of the block at fault, and one block that is right. With the first fault of its kind only. */
  schema?: string;
  example?: JsonObject;
}

const MOST_FAULTS = 12;
const MOST_SCHEMAS = 3;

/** The faults as the bot gets them: the first of each kind of block brings its fields and one example (rule 10). */
export function taught(faults: readonly Fault[], kinds: ReadonlyMap<string, string>): Lesson[] {
  const told = new Set<string>();
  return faults.slice(0, MOST_FAULTS).map((f) => {
    const id = blockOf(f.path);
    // An operation of a change is no part of a view.
    if (/^(ops|rev)\b/.test(f.path)) return f;
    const kind = id === null ? (f.path.startsWith('actions') ? 'action' : 'view') : (kinds.get(id) ?? '');
    const name = kind === 'action' ? 'Action' : kind === 'view' ? 'View' : KINDS.get(kind);
    const example = kind === 'action' ? ACTION : SNIPPETS[kind];
    if (name === undefined || told.has(kind) || told.size === MOST_SCHEMAS) return f;
    told.add(kind);
    // The whole view stands on every block; its own fields are enough here.
    const schema = kind === 'view' ? linesOf('View', new Set()) : schemaText([name]);
    return { ...f, schema, ...(example === undefined ? {} : { example }) };
  });
}

export const lessonJson = (l: Lesson): Json => ({ ...l });
