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

/**
 * What holds other elements, by the form itself. In the old form a value ends by itself and these never do: one that nothing
 * closes has lost its end, and what it held would be lost too.
 */
const HOLDERS: ReadonlySet<string> = new Set([
  ...['OFX', 'SONRS', 'STATUS', 'FI', 'STMTRS', 'CCSTMTRS', 'INVSTMTRS', 'CURRENCY', 'ORIGCURRENCY'],
  ...['BANKACCTFROM', 'BANKACCTTO', 'CCACCTFROM', 'CCACCTTO', 'INVACCTFROM', 'INVACCTTO', 'PAYEE'],
  ...['BANKTRANLIST', 'BANKTRANLISTP', 'STMTTRN', 'STMTTRNP', 'EXTDPAYEE', 'IMAGEDATA'],
  ...['LEDGERBAL', 'AVAILBAL', 'BALLIST', 'BAL', 'INVBAL', 'INV401K', 'INV401KBAL', 'REWARDINFO'],
  ...['INVTRANLIST', 'INVBANKTRAN', 'INVTRAN', 'INVBUY', 'INVSELL', 'SECID', 'CLOSUREOPT', 'INCOME'],
  ...['BUYDEBT', 'BUYMF', 'BUYOPT', 'BUYOTHER', 'BUYSTOCK', 'SELLDEBT', 'SELLMF', 'SELLOPT', 'SELLOTHER'],
  ...['SELLSTOCK', 'INVEXPENSE', 'JRNLFUND', 'JRNLSEC', 'MARGININTEREST', 'REINVEST', 'RETOFCAP', 'SPLIT'],
  ...['TRANSFER', 'INVPOSLIST', 'INVPOS', 'POSDEBT', 'POSMF', 'POSOPT', 'POSOTHER', 'POSSTOCK'],
  ...['INVOOLIST', 'OO', 'OOBUYDEBT', 'OOBUYMF', 'OOBUYOPT', 'OOBUYOTHER', 'OOBUYSTOCK', 'OOSELLDEBT'],
  ...['OOSELLMF', 'OOSELLOPT', 'OOSELLOTHER', 'OOSELLSTOCK', 'SWITCHMF', 'SECLIST', 'SECINFO', 'DEBTINFO'],
  ...['MFINFO', 'OPTINFO', 'OTHERINFO', 'STOCKINFO'],
  ...['MFASSETCLASS', 'PORTION', 'FIMFASSETCLASS', 'FIPORTION'],
]);
/** Each kind of message, and the answer to one. */
const MESSAGE = /(?:MSGSRSV\d+|TRNRS)$/u;
/** Beside its days each entry of these holds elements, also one of a kind that is not known here. */
const LISTS: ReadonlySet<string> = new Set([
  ...['BANKTRANLIST', 'BANKTRANLISTP', 'INVTRANLIST', 'INVPOSLIST', 'INVOOLIST', 'BALLIST', 'SECLIST'],
]);
export const DAYS: ReadonlySet<string> = new Set(['DTSTART', 'DTEND']);

const CROSSED = 'its parts do not close in their order';
const EARLY = 'it ends too early';
/** The first line of the old form. Everything else is XML, in which each part has its end. */
const OLD_FORM = /^\s*OFXHEADER\s*:/iu;
const TAG = /<(\/?)([A-Za-z][\w.]*)\s*(\/?)>/gu;
/** All of an XML text, piece by piece: a tag, a sign that begins none, or what stands between two of them. */
const PIECE = /<(\/?)([A-Za-z_][\w.:-]*)\s*(\/?)>|<|[^<]+/gu;
const ASIDE = /<!--[^]*?-->|<!\[CDATA\[([^]*?)\]\]>/gu;
const SIGNS: Readonly<Record<string, string>> = {
  ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' },
};
/** Only the signs that the form knows. Nothing is looked up and nothing grows. */
const plainly = (text: string): string => {
  const plain = text
    .replaceAll(/<!\[CDATA\[([^]*?)\]\]>/gu, '$1')
    .replaceAll(/&(?:#(\d{1,7})|([a-z]{2,4}));/gu, (all: string, code?: string, name?: string) => {
      if (name !== undefined) return SIGNS[name] ?? all;
      const n = Number(code);
      return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : all;
    })
    .trim();
  if (plain.length > LIMITS.text) throw tooLarge('one text in the file is longer than 1 MB');
  return plain;
};
const requireDepth = (depth: number): void => {
  if (depth > LIMITS.xmlDepth) throw tooLarge(`it is nested deeper than ${LIMITS.xmlDepth} levels`);
};

/**
 * Reads both forms of it: the old one, in which a value has no closing tag, and the new one, which is XML. A file that ends
 * in the middle is refused, for a part of the payments would look like all of them.
 */
export function nodesOf(text: string): Node {
  if (/<!(?:DOCTYPE|ENTITY)/iu.test(text)) throw broken('it has a document type definition');
  return OLD_FORM.test(text) ? oldForm(text) : strictly(text);
}

/** XML: each part is closed by its own name, in order, and holds a text or other parts. Nothing is guessed. */
function strictly(text: string): Node {
  const all = text
    .replaceAll(ASIDE, (_, said?: string) => (said ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
    .replace(/^\s*(?:<\?[^>]*\?>\s*)*/u, '');
  const root: Node = { name: '', text: '', children: [] };
  /** The parts that are open, each with its name as it is written. */
  const open: { node: Node; as: string }[] = [{ node: root, as: '' }];
  let count = 0;
  for (const [piece, end, as, empty] of all.matchAll(PIECE)) {
    const at = open.at(-1)?.node ?? root;
    if (as === undefined) {
      if (piece === '<' || (at === root && piece.trim() !== '')) throw broken(CROSSED);
      at.text += piece;
      continue;
    }
    count += 1;
    if (count > LIMITS.cells) throw tooLarge('the file has too many entries');
    if (end === '/') {
      if (at === root || empty === '/' || open.at(-1)?.as !== as) throw broken(CROSSED);
      const said = plainly(at.text);
      if (said !== '' && at.children.length > 0) throw broken(CROSSED);
      at.text = said;
      open.pop();
      continue;
    }
    // Nothing stands beside the one part that holds all the others.
    if (at === root && root.children.length > 0) throw broken(CROSSED);
    const node: Node = { name: as.toUpperCase(), text: '', children: [] };
    at.children.push(node);
    if (empty === '/') continue;
    open.push({ node, as });
    requireDepth(open.length);
  }
  const [top] = root.children;
  if (open.length > 1 || top === undefined) throw broken(EARLY);
  if (top.name !== 'OFX') throw broken(CROSSED);
  return top;
}

/** The old form, in which a value ends where the next tag begins. */
function oldForm(text: string): Node {
  const start = /<OFX>/iu.exec(text)?.index ?? 0;
  const tags = [...text.slice(start).matchAll(TAG)];
  if (tags.length > LIMITS.cells) throw tooLarge('the file has too many entries');
  const closed = new Set(tags.filter((t) => t[1] === '/').map((t) => String(t[2]).toUpperCase()));
  if (!closed.has('OFX')) throw broken(EARLY);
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
    const isEntry = value === '' && LISTS.has(open.at(-1)?.name ?? '') && !DAYS.has(name);
    const isHolder = HOLDERS.has(name) || MESSAGE.test(name) || isEntry;
    if (isHolder && tag[3] !== '/' && (value !== '' || !closed.has(name))) throw broken(CROSSED);
    const node: Node = { name, text: value, children: [] };
    open.at(-1)?.children.push(node);
    // A name that nothing closes in the whole file is a value that was left empty.
    const isValue = value !== '' || tag[3] === '/' || !closed.has(name);
    last = isValue ? name : '';
    if (isValue) return;
    open.push(node);
    requireDepth(open.length);
  });
  const [top] = root.children;
  if (open.length > 1 || top?.name !== 'OFX') throw broken(EARLY);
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
