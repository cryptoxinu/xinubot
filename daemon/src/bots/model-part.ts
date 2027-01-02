import type { Json } from '@xinu/proto';
import { type Document, type Node, type Pair, type Scalar, isMap, stringify } from 'yaml';
import { plainDocument } from '../plain-yaml.ts';
import {
  type ModelRole,
  type OwnChoice,
  type Routing,
  modelFields,
  ownModels,
  readBot,
  routingFields,
  routingOf,
} from './bot-file.ts';

/** The part `model` of a `BOT.yaml` as it stands there: its lines, and those with nothing or a comment right above. */
export interface ModelPart {
  text: string;
  /** The field before it. Null: it is the first. */
  after: string | null;
}
/** What a change made of the part. Null: there was none. */
export interface PartChange {
  before: ModelPart | null;
  after: ModelPart | null;
}

interface Field {
  name: string;
  /** Its lines, from the first to before the last. */
  from: number;
  to: number;
}
const BLANK = /^(?:\s*|#.*|\.\.\.\s*)$/;

/** The fields of the file with their lines. Null: they do not stand one below the other. */
function fieldsOf(text: string): { lines: string[]; fields: Field[] } | null {
  const { doc, lineOf } = plainDocument(text);
  if (!isMap(doc.contents) || doc.contents.flow === true) return null;
  const lines = text.split('\n');
  const starts = (doc.contents.items as Pair<Scalar, Node | null>[]).map(({ key }, i) => {
    let from = lineOf(key) - 1;
    // What is above the first field is said of the whole file.
    while (i > 0 && lines[from - 1]?.startsWith('#') === true) from -= 1;
    while (i > 0 && lines[from - 1]?.trim() === '') from -= 1;
    return { name: String(key.value), from };
  });
  const fields = starts.map((f, i) => {
    let to = starts[i + 1]?.from ?? lines.length;
    while (BLANK.test(lines[to - 1] ?? 'x')) to -= 1;
    return { ...f, to };
  });
  return { lines, fields };
}

export function modelPart(text: string): ModelPart | null {
  const seen = fieldsOf(text);
  if (seen === null) {
    const model = plainDocument(text).doc.getIn(['model'], true);
    return model === undefined ? null : { text: stringify({ model }), after: null };
  }
  const { lines, fields } = seen;
  const at = fields.findIndex((f) => f.name === 'model');
  const found = fields[at];
  if (found === undefined) return null;
  return { text: lines.slice(found.from, found.to).join('\n'), after: fields[at - 1]?.name ?? null };
}

/** The text with these models for a role, or with none. Every other line of it stays as it is, to the letter. */
export function withModels(text: string, role: ModelRole, choice: OwnChoice | null): string {
  if (JSON.stringify(ownModels(readBot(text).file.model, role)) === JSON.stringify(choice)) return text;
  return edited(text, (doc) => {
    const set = (path: string[], value: Json): void => {
      if (value !== null) doc.setIn(path, doc.createNode(value));
      else if (doc.hasIn(path)) doc.deleteIn(path);
    };
    for (const [field, value] of Object.entries(modelFields(role, choice))) set(['model', field], value);
    set(['model', 'balanced', role], choice?.balanced ?? null);
    set(['model', 'effort', role], choice?.effort ?? null);
  });
}

/** The text with this agent for the bot. What is chosen for its roles stays, and counts again without it. */
export function withRouting(text: string, routing: Routing): string {
  const wanted = routingOf(routing);
  if (JSON.stringify(routingOf(readBot(text).file.model)) === JSON.stringify(wanted)) return text;
  return edited(text, (doc) => {
    for (const [field, value] of Object.entries(routingFields(wanted)))
      if (value !== null) doc.setIn(['model', field], doc.createNode(value));
      else if (doc.hasIn(['model', field])) doc.deleteIn(['model', field]);
  });
}

/** Where the part `model` says something of a role, its spare models too. */
const pathsOf = (role: ModelRole): string[][] => [
  ...(role === 'primary' ? ['primary', 'fallback'] : [role]).map((f) => ['model', f]),
  ['model', 'balanced', role],
  ['model', 'effort', role],
];
/** Whether two of these parts say the same of a role. */
export function sameOf(role: ModelRole, a: ModelPart | null, b: ModelPart | null): boolean {
  const said = (part: ModelPart | null): string => {
    const doc = part === null ? null : plainDocument(part.text).doc;
    return JSON.stringify(pathsOf(role).map((path) => doc?.getIn(path, true) ?? null));
  };
  return said(a) === said(b);
}

/**
 * The text with its part `model` as it was before a change of this role. When something else of the part has been changed
 * since, only what belongs to the role goes back.
 */
export function withPartBack(text: string, role: ModelRole, { before, after }: PartChange): string {
  const seen = fieldsOf(text);
  if (seen !== null && modelPart(text)?.text === after?.text) return checked(replaced(seen, before));
  const was = before === null ? null : plainDocument(before.text).doc;
  return edited(text, (doc) => {
    for (const path of pathsOf(role)) {
      const node = was?.getIn(path, true);
      if (node !== undefined) doc.setIn(path, node);
      else if (doc.hasIn(path)) doc.deleteIn(path);
    }
  });
}

/** Changes the part alone, so that nothing of the other fields is written anew. */
function edited(text: string, change: (doc: Document) => void): string {
  const seen = fieldsOf(text);
  const part = modelPart(text);
  const { doc } = plainDocument(seen === null ? text : (part?.text ?? 'model:'));
  // A field without a value takes none below it.
  if (doc.getIn(['model']) === null) doc.deleteIn(['model']);
  change(doc);
  for (const path of [['model', 'balanced'], ['model', 'effort'], ['model']]) {
    const left = doc.getIn(path);
    if (isMap(left) && left.items.length === 0) doc.deleteIn(path);
  }
  const written = doc.toString({ lineWidth: 0 }).trimStart();
  if (seen === null) return checked(written);
  const [above = ''] = /^\s*/.exec(part?.text ?? '') ?? [];
  const after = part === null ? (seen.fields.at(-1)?.name ?? null) : part.after;
  return checked(replaced(seen, doc.hasIn(['model']) ? { text: above + written.trimEnd(), after } : null));
}
const checked = (text: string): string => {
  readBot(text);
  return text;
};

/** The text with this part in the place of its own. */
function replaced({ lines, fields }: { lines: string[]; fields: Field[] }, part: ModelPart | null): string {
  const own = part === null ? [] : part.text.split('\n');
  const there = fields.find((f) => f.name === 'model');
  if (there !== undefined) return lines.toSpliced(there.from, there.to - there.from, ...own).join('\n');
  const above = fields.find((f) => f.name === part?.after);
  const at = part?.after === null ? fields[0]?.from : (above ?? fields.at(-1))?.to;
  return lines.toSpliced(at ?? lines.length, 0, ...own).join('\n');
}
