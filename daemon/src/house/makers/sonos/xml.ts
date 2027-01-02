import { sax } from '../../../documents/sax.ts';
import { ConnectionError } from '../../../connections/oauth.ts';

// What a speaker answers is XML from a stranger in the home: read with an end to its depth and its size, and nothing in it
// is followed.

/** One element with what stands in it. */
export interface Node {
  /** Without its prefix: "dc:title" is "title". */
  name: string;
  attributes: Readonly<Record<string, string>>;
  children: Node[];
  text: string;
}
const DEEPEST = 24;
const MOST_NODES = 5_000;
const bad = (): ConnectionError => new ConnectionError('bad_answer');
const localOf = (name: string): string => name.slice(name.indexOf(':') + 1);

/** Throws for what is no sound XML, or more of it than a speaker has to say. */
export function readXml(text: string): Node {
  const root: Node = { name: '', attributes: {}, children: [], text: '' };
  const open = [root];
  let n = 0;
  const parser = sax.parser(true, { position: false, strictEntities: true, maxTagDepth: DEEPEST });
  parser.ondoctype = parser.onerror = () => {
    throw bad();
  };
  parser.onopentag = ({ name, attributes }) => {
    if (++n > MOST_NODES) throw bad();
    const node: Node = { name: localOf(name), attributes: { ...attributes }, children: [], text: '' };
    open.at(-1)?.children.push(node);
    open.push(node);
  };
  parser.onclosetag = () => void open.pop();
  parser.ontext = parser.oncdata = (t) => {
    const at = open.at(-1);
    if (at !== undefined) at.text += t;
  };
  try {
    parser.write(text).close();
  } catch {
    throw bad();
  }
  return root;
}

/** Every element of this name, however deep it lies. */
export function allOf(at: Node, name: string): Node[] {
  return at.children.flatMap((c) => [...(c.name === name ? [c] : []), ...allOf(c, name)]);
}
export const textOf = (at: Node, name: string): string | undefined => allOf(at, name)[0]?.text;

const MARKS: Readonly<Record<string, string>> = {
  ...{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' },
};
export const escaped = (text: string): string => text.replace(/[&<>"']/g, (c) => MARKS[c] ?? '');
