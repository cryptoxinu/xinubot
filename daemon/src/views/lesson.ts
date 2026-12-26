import type { Json, JsonObject } from '@xinu/proto';
import { KINDS, type Node, nodeOf, refOf, resolved } from './form.ts';
import { type Fault, type FaultCode, blockOf } from './report.ts';
import { EXAMPLES_OF, SNIPPETS } from './snippets.ts';

/** What goes back with a view at fault: every fault in one lesson, so that one more try is enough (rule 10, K90-8). */

/** 400 tokens, as `textTokens` counts them, less the sentence that stands behind the lesson. */
const MOST_BYTES = 1_300;
const sizeOf = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

export interface Lesson {
  faults: { path: string; code?: FaultCode; says: string }[];
  /** What stood at fault has these fields. */
  fields?: string;
  /** One such thing that is right. */
  example?: JsonObject;
}

interface Told {
  path: string;
  code: FaultCode;
  says: string;
  times: number;
}

/** "blocks.a.rows[3].colour" and the same in row 7 are one fault. */
const placeOf = (path: string): string => path.replace(/\[\d+\]/g, '[]');

function together(faults: readonly Fault[]): Told[] {
  const all = new Map<string, Told>();
  for (const f of faults) {
    const place = placeOf(f.path);
    const key = `${place} ${f.code} ${f.says.replace(/\d+/g, '')}`;
    const there = all.get(key);
    if (there === undefined) all.set(key, { ...f, times: 1 });
    else {
      there.times++;
      there.path = place;
    }
  }
  return [...all.values()];
}

const firstSentence = (says: string): string => /^.*?[.?](?=\s)/.exec(says)?.[0] ?? says;
const cut = (says: string, max: number): string => (says.length <= max ? says : `${says.slice(0, max - 1)}…`);

/** The names of what a path leads to: "blocks.pumps.rows[2].end" of a table lies in a TableRow. */
export function typeAt(path: string, kinds: ReadonlyMap<string, string>): string {
  if (path.startsWith('actions')) return 'Action';
  const id = blockOf(path);
  if (id === null) return 'View';
  const own = KINDS.get(kinds.get(id) ?? '');
  if (own === undefined) return 'View';
  let name: string = own;
  const steps = path.slice(`blocks.${id}.`.length).split(/[.[]/);
  for (const step of steps) {
    const field: Node | undefined = nodeOf(name).properties?.[step];
    if (field === undefined) continue;
    const next: string | undefined =
      refOf(field) ?? (field.items === undefined ? undefined : refOf(field.items));
    const node = next === undefined ? undefined : nodeOf(next);
    if (next === undefined || node?.properties === undefined) continue;
    name = next;
  }
  return name;
}

/** "title*, detail, end (text or number), state (done|now|...)": the fields of a type in one line. */
export function fieldsIn(name: string): string {
  const { properties = {}, required = [] } = nodeOf(name);
  const said = Object.entries(properties)
    .filter(([k, n]) => !/by code\b/.test(n.description ?? '') && !['v', 'rev', 'asOf'].includes(k))
    .map(([k, n]) => {
      const { enum: members, 'x-json': free } = resolved(n);
      const what = members !== undefined ? ` ${members.join('|')}` : free === true ? ' {name: value}' : '';
      return `${k}${required.includes(k) ? '*' : ''}${what}`;
    });
  return `${name}: ${said.join(', ')}`;
}

/** All faults, with the fields and an example of what most of them lie in as far as there is room. */
export function lessonOf(faults: readonly Fault[], kinds: ReadonlyMap<string, string>): Lesson {
  const all = together(faults);
  const told = (says: (s: string) => string): Lesson['faults'] =>
    all.map(({ path, code, says: s, times }) => ({
      path,
      code,
      says: `${says(s)}${times > 1 ? ` (${times} times)` : ''}`,
    }));
  const fitting = [
    told((s) => s),
    told(firstSentence),
    told((s) => cut(firstSentence(s), 90)),
    told((s) => cut(firstSentence(s), 50)),
  ].find((list) => sizeOf(list) <= MOST_BYTES);
  // So many that not even a word for each has room: their places alone still name every one.
  const lesson: Lesson = { faults: fitting ?? byCode(all) };
  const names = all
    // A change of a view is no part of one, and a fault about a missing thing has said what it needs.
    .filter(
      (f) =>
        !/^(ops|rev|id)\b/.test(f.path) &&
        ['unknown_field', 'missing', 'wrong_type', 'not_one_of'].includes(f.code),
    )
    .map((f) => typeAt(f.path.replace(/\.[^.]*$/, ''), kinds));
  const most = [...Map.groupBy(names, (n) => n)].sort((a, b) => b[1].length - a[1].length).map(([n]) => n);
  const room = (more: Partial<Lesson>): boolean => sizeOf({ ...lesson, ...more }) <= MOST_BYTES;
  for (const name of most) {
    const fields = [lesson.fields, fieldsIn(name)].filter((x) => x !== undefined).join('\n');
    if (room({ fields })) lesson.fields = fields;
  }
  const [first] = all;
  const kind = first === undefined ? undefined : kinds.get(blockOf(first.path) ?? '');
  const example = EXAMPLES_OF[most[0] ?? ''] ?? (kind === undefined ? undefined : SNIPPETS[kind]);
  if (example !== undefined && room({ example })) lesson.example = example;
  return lesson;
}

/** One line for each kind of fault, with every place it stands at. */
function byCode(all: readonly Told[]): Lesson['faults'] {
  const lines = [...Map.groupBy(all, (f) => f.code)].map(([code, list]) => {
    const [first] = list;
    const paths = list.map((f) => f.path.replace(/^blocks\./, ''));
    return { path: paths.join(', '), code, says: cut(firstSentence(first?.says ?? ''), 60) };
  });
  while (sizeOf(lines) > MOST_BYTES) {
    const longest = lines.reduce((a, b) => (a.path.length >= b.path.length ? a : b));
    const parts = longest.path.split(', ');
    if (parts.length < 4) break;
    // The names of the blocks are enough where one block has many.
    const blocks = [...new Set(parts.map((x) => x.split('.', 1)[0] ?? x))].join(', ');
    longest.path =
      blocks.length < longest.path.length ? blocks : cut(blocks, Math.floor(blocks.length * 0.8));
  }
  return lines;
}

export const lessonJson = (l: Lesson): JsonObject => JSON.parse(JSON.stringify(l)) as Record<string, Json>;
