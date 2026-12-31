import { LIMITS, broken, tooLarge } from '../limits.ts';

/** One element of an export. It holds a text or other elements, never both. */
export interface Node {
  name: string;
  text: string;
  children: Node[];
}

/** Whether a text is an export in the Open Financial Exchange form (.ofx, .qfx), whatever its name says. */
export const isOfx = (head: string): boolean =>
  /^\s*(?:OFXHEADER\s*:|(?:<\?xml[^>]*\?>\s*)?(?:<\?OFX\b|<OFX>))/iu.test(head);

/** What holds other elements in every export. One that nothing closes has lost its end, and what it held would be lost too. */
const HOLDERS: ReadonlySet<string> = new Set([
  ...['STMTRS', 'CCSTMTRS', 'INVSTMTRS', 'BANKACCTFROM', 'CCACCTFROM', 'INVACCTFROM', 'FI', 'CURRENCY'],
  ...['BANKTRANLIST', 'INVTRANLIST', 'STMTTRN', 'INVBANKTRAN', 'INVTRAN', 'LEDGERBAL', 'INVBAL'],
  ...['INVPOSLIST', 'INVPOS', 'SECLIST', 'SECINFO', 'SECID', 'PAYEE'],
]);

const CROSSED = 'its parts do not close in their order';
const TAG = /<(\/?)([A-Za-z][\w.]*)\s*(\/?)>/gu;
const SIGNS: Readonly<Record<string, string>> = {
  ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' },
};
/** Only the signs that the form knows. Nothing is looked up and nothing grows. */
const plainly = (text: string): string =>
  text
    .replaceAll(/<!\[CDATA\[([^]*?)\]\]>/gu, '$1')
    .replaceAll(/&(?:#(\d{1,7})|([a-z]{2,4}));/gu, (all: string, code?: string, name?: string) => {
      if (name !== undefined) return SIGNS[name] ?? all;
      const n = Number(code);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : all;
    })
    .trim();

/**
 * Reads both forms of it: the old one, in which a value has no closing tag, and the new one, which is XML. A file that ends
 * in the middle is refused, for a part of the payments would look like all of them.
 */
export function nodesOf(text: string): Node {
  if (/<!(?:DOCTYPE|ENTITY)/iu.test(text)) throw broken('it has a document type definition');
  const start = /<OFX>/iu.exec(text)?.index ?? 0;
  const tags = [...text.slice(start).matchAll(TAG)];
  if (tags.length > LIMITS.cells) throw tooLarge('the file has too many entries');
  const closed = new Set(tags.filter((t) => t[1] === '/').map((t) => String(t[2]).toUpperCase()));
  if (!closed.has('OFX')) throw broken('it ends too early');
  const root: Node = { name: '', text: '', children: [] };
  const open: Node[] = [root];
  /** The value that was read last, whose closing tag may follow. */
  let last = '';
  tags.forEach((tag, i) => {
    const name = String(tag[2]).toUpperCase();
    if (tag[1] === '/') {
      if (last === name) {
        last = '';
        return;
      }
      if (open.length < 2 || open.at(-1)?.name !== name) throw broken(CROSSED);
      open.pop();
      return;
    }
    const from = start + tag.index + tag[0].length;
    const value = plainly(text.slice(from, start + (tags[i + 1]?.index ?? text.length - start)));
    if (value.length > LIMITS.text) throw tooLarge('one text in the file is longer than 1 MB');
    if (HOLDERS.has(name) && tag[3] !== '/' && !closed.has(name)) throw broken(CROSSED);
    const node: Node = { name, text: value, children: [] };
    open.at(-1)?.children.push(node);
    // A name that nothing closes in the whole file is a value that was left empty.
    const isValue = value !== '' || tag[3] === '/' || !closed.has(name);
    last = isValue ? name : '';
    if (isValue) return;
    open.push(node);
    if (open.length > LIMITS.xmlDepth) throw tooLarge(`it is nested deeper than ${LIMITS.xmlDepth} levels`);
  });
  const [top] = root.children;
  if (open.length > 1 || top?.name !== 'OFX') throw broken('it ends too early');
  return top;
}

/** The first element of this name below another, at any depth. */
export function under(node: Node | undefined, name: string): Node | undefined {
  for (const child of node?.children ?? []) {
    const found = child.name === name ? child : under(child, name);
    if (found !== undefined) return found;
  }
  return undefined;
}
export const allUnder = (node: Node, names: ReadonlySet<string>): Node[] =>
  node.children.flatMap((c) => (names.has(c.name) ? [c] : allUnder(c, names)));
/** The text by a path of names, each directly inside the one before it. */
export const textAt = (node: Node | undefined, ...path: string[]): string =>
  path.reduce<Node | undefined>((at, name) => at?.children.find((c) => c.name === name), node)?.text ?? '';
