import { type Document, type YAMLMap, isMap, isNode, isScalar, visit } from 'yaml';
import { readBot, withRights, writeBot } from '../../bots/bot-file.ts';
import { XinuError } from '../../errors.ts';
import { NotPlain, plainDocument } from '../../plain-yaml.ts';

// `BOT.yaml` while something is taken out of it. It has to be a bot afterwards, so no line is ever cut out of it.

export const BOT = /^bots\/([^/]+)\/BOT\.yaml$/u;
/** Copies of what the owner has signed: the policy says them, and a purge changes none of it. */
export const RIGHTS = new Set(['spaces', 'primary', 'archived', 'mode', 'tools', 'peers_readable']);
const LONGEST_NAME = 40;
/** A name for one that has lost its own: that of its folder. */
const nameOf = (slug: string): string => [...slug].slice(0, LONGEST_NAME).join('');

/** The document of a file; null for one that cannot be read, as an old version may be. */
export function documentIn(text: string | null): Document | null {
  try {
    return text === null ? null : plainDocument(text).doc;
  } catch (e) {
    if (e instanceof NotPlain) return null;
    throw e;
  }
}

/** `clean`, or a bot of which nothing is known, with the rights that stand in `is`. */
export function withRightsOf(slug: string, clean: string | null, is: string): string {
  try {
    const { says, file } = readBot(is);
    const text = clean ?? writeBot({ name: nameOf(slug) }, says);
    return withRights(text, { rights: says, archived: file.archived });
  } catch (e) {
    if (e instanceof XinuError) return clean ?? `name: ${JSON.stringify(nameOf(slug))}\n`;
    throw e;
  }
}

// -- Remarks

interface Remarked {
  comment?: string | null | undefined;
  commentBefore?: string | null | undefined;
}
const linesOf = (text: string | null | undefined): string[] => text?.split('\n') ?? [];
/** Every place of a file that can hold a comment. */
function remarked(doc: Document): Remarked[] {
  const found: Remarked[] = [doc];
  visit(doc, { Node: (_, node) => void found.push(node) });
  return found;
}
export function remarksIn(doc: Document | null): string[] {
  return (doc === null ? [] : remarked(doc))
    .flatMap((x) => [...linesOf(x.commentBefore), ...linesOf(x.comment)])
    .map((line) => line.trim())
    .filter((line) => line !== '');
}
export function withoutRemarks(doc: Document, goes: (line: string) => boolean): void {
  const left = (text: string | null | undefined): string | null => {
    const lines = linesOf(text).filter((line) => !goes(line.trim()));
    return lines.length === 0 ? null : lines.join('\n');
  };
  for (const x of remarked(doc)) {
    if (x.commentBefore != null) x.commentBefore = left(x.commentBefore);
    if (x.comment != null) x.comment = left(x.comment);
  }
}

// -- By words

/** What stands in a field, without the names of the fields below it. */
function valuesIn(node: unknown): string[] {
  const found: string[] = [];
  if (isNode(node)) visit(node, { Scalar: (at, x) => void (at === 'key' || found.push(String(x.value))) });
  return found;
}
const keyOf = (key: unknown): string => String(isScalar(key) ? key.value : key);

/** Each text of the file that a purge can take out of it. One that cannot be read has only its lines. */
export function textsOfBot(text: string): string[] {
  const doc = documentIn(text);
  if (doc === null || !isMap(doc.contents)) return text.split('\n');
  const fields = doc.contents.items.filter(({ key }) => !RIGHTS.has(keyOf(key)));
  return [...fields.flatMap(({ value }) => valuesIn(value)), ...remarksIn(doc)];
}

/**
 * The file without the values and remarks that go. A field then has its default, a name is that of the folder, and a
 * list counts as one value. It is a bot as before: one that would not open keeps its name and rights alone.
 */
export function botWithout(path: string, text: string, goes: (text: string) => boolean): string {
  if (!textsOfBot(text).some(goes)) return text;
  const [, slug = ''] = BOT.exec(path) ?? [];
  const doc = documentIn(text);
  if (doc === null || !isMap(doc.contents)) return withRightsOf(slug, null, text);
  const strip = (map: YAMLMap, isTop: boolean): void => {
    for (const { key, value } of [...map.items]) {
      const name = keyOf(key);
      if (isTop && RIGHTS.has(name)) continue;
      if (isMap(value) && value.items.length > 0) {
        strip(value, false);
        if (value.items.length === 0) map.delete(key);
      } else if (valuesIn(value).some(goes)) {
        if (isTop && name === 'name') doc.set(name, nameOf(slug));
        else map.delete(key);
      }
    }
  };
  strip(doc.contents, true);
  withoutRemarks(doc, goes);
  const left = doc.toString({ lineWidth: 0 });
  try {
    readBot(left);
    return left;
  } catch (e) {
    if (e instanceof XinuError) return withRightsOf(slug, null, text);
    throw e;
  }
}
