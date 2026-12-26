import type { JsonObject } from '@xinu/proto';
import { isMap, isScalar, isSeq } from 'yaml';
import { XinuError } from '../errors.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { type RulesFile, digestOf } from './file-state.ts';
import { FILE_KINDS, ITEM_KEY } from './staging.ts';

export const LIST = { 'rules.yaml': 'items', 'grants.yaml': 'grants' } as const;
export const GRANT_FIELDS = [
  ...['tool', 'operation', 'subject', 'bot', 'space', 'codeSource', 'coversTainted', 'coversDisclosure'],
  ...['mandateId', 'covers', 'perDay', 'sameText', 'maxUses'],
];
const GRANT_ID = /^grt_[0-9A-Z]{26}$/;

/** Why the owner's file cannot be used, in words for a notice. It repeats nothing that the file says. */
export class Unusable extends Error {}

/** One entry of a file, or the same of the database. */
export interface Entry {
  key: string;
  digest: string;
  content: JsonObject;
}
/** With the lines on which it begins and on which its value stands. */
export type FileEntry = Entry & { line: number; valueLine: number };

export const entry = (key: string, content: JsonObject): Entry => ({
  ...{ key, digest: digestOf(content), content },
});

/** What is wrong with an entry is said with its line. */
export function onLine<T>(line: number, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof Unusable || e instanceof XinuError) throw new Unusable(`line ${line}: ${e.message}`);
    throw e;
  }
}
const wrongOn = (line: number, why: string): never => {
  throw new Unusable(`line ${line}: ${why}`);
};

/** Plain data only: no references, no tags and no key twice. */
export function entriesIn(file: RulesFile, text: string): FileEntry[] {
  let plain: ReturnType<typeof plainDocument>;
  try {
    plain = plainDocument(text);
  } catch (e) {
    if (e instanceof NotPlain) return wrongOn(e.line, e.why);
    throw e;
  }
  const { doc, lineOf } = plain;

  const name = LIST[file];
  const only = `the file holds only the list "${name}"`;
  const top = doc.contents;
  if (!isMap(top)) return wrongOn(lineOf(top), only);
  for (const { key } of top.items) if (!isScalar(key) || key.value !== name) wrongOn(lineOf(key), only);
  const pair = top.items[0];
  const list = pair?.value;
  if (pair === undefined || list === null || (isScalar(list) && list.value === null)) return [];
  if (!isSeq(list)) return wrongOn(lineOf(pair.key), `"${name}" is no list`);

  const entries = list.items.flatMap((node) => {
    const line = lineOf(node);
    if (!isMap(node)) return wrongOn(line, 'this is no entry');
    const lineOfField = (field: string): number =>
      lineOf(node.items.find(({ key }) => isScalar(key) && key.value === field)?.key ?? node);
    const content = node.toJS(doc) as JsonObject;
    const found = file === 'rules.yaml' ? itemIn(content, lineOfField) : grantIn(content, lineOfField);
    return found === null ? [] : [{ ...found, line, valueLine: lineOfField('value') }];
  });
  const keys = new Set<string>();
  for (const { key, line } of entries) {
    if (keys.has(key)) wrongOn(line, 'this entry is there twice');
    keys.add(key);
  }
  return entries;
}

type LineOfField = (field: string) => number;
function checkFields(x: JsonObject, known: readonly string[], line: LineOfField, why: string): void {
  const other = Object.keys(x).find((k) => !known.includes(k));
  if (other !== undefined) wrongOn(line(other), why);
}

/** An item without a value is one that is gone. */
function itemIn(x: JsonObject, line: LineOfField): Entry | null {
  checkFields(x, ['kind', 'key', 'value'], line, 'an entry has only kind, key and value');
  const { key, value = null } = x;
  const kind = FILE_KINDS.find((k) => k === x['kind']);
  if (kind === undefined) return wrongOn(line('kind'), 'a file cannot change an entry of this kind');
  if (key === undefined) return wrongOn(line('kind'), 'the entry has no key');
  if (typeof key !== 'string' || !ITEM_KEY.test(key)) return wrongOn(line('key'), 'this can be no key');
  return value === null ? null : entry(`${kind} ${key}`, { kind, key, value });
}

function grantIn(x: JsonObject, line: LineOfField): Entry {
  checkFields(x, ['id', 'state', 'until', ...GRANT_FIELDS], line, 'a grant has no such field');
  const { id } = x;
  if (id === undefined) return entry(`new ${digestOf(x)}`, x);
  if (typeof id !== 'string' || !GRANT_ID.test(id)) return wrongOn(line('id'), 'this is no id of a grant');
  return entry(id, x);
}
