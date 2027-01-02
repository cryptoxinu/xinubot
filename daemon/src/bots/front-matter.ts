import type { Json } from '@xinu/proto';
import { Document, isMap } from 'yaml';
import { plainDocument } from '../plain-yaml.ts';

const FRONT = /^---\n([\s\S]*?\n)?---(?:\n|$)/;

/** What stands between the two lines of dashes at the beginning of a Markdown file. Throws `NotPlain`. */
export function frontOf(text: string): Record<string, unknown> {
  const front: unknown = plainDocument(FRONT.exec(text)?.[1] ?? '').doc.toJS();
  return typeof front === 'object' && front !== null && !Array.isArray(front) ? { ...front } : {};
}

/** What stands below it. */
export const bodyOf = (text: string): string => text.replace(FRONT, '');

/** Sets one field of it, or takes it away. What is empty after that goes too, and the rest is written in one form. */
export function withFront(text: string, path: readonly string[], value: Json | undefined): string {
  const found = FRONT.exec(text);
  const { doc } = plainDocument(found?.[1] ?? '');
  const front = isMap(doc.contents) ? doc : new Document({});
  if (value !== undefined) front.setIn(path, value);
  else if (front.hasIn(path)) {
    front.deleteIn(path);
    for (let n = path.length - 1; n > 0; n--) {
      const above = front.getIn(path.slice(0, n));
      if (isMap(above) && above.items.length === 0) front.deleteIn(path.slice(0, n));
    }
  } else if (found === null) return text;
  const body = found === null ? text : text.slice(found[0].length);
  if (isMap(front.contents) && front.contents.items.length === 0) return body;
  return `---\n${front.toString({ lineWidth: 0 })}---\n${body}`;
}
