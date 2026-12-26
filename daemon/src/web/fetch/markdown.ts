import type { Element, Node } from './tree.ts';

const BLOCKS = new Set(
  (
    'ADDRESS ARTICLE ASIDE BLOCKQUOTE BODY DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM H1 H2 H3 H4 H5 ' +
    'H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TFOOT THEAD TR UL CENTER'
  ).split(' '),
);
/** A page that is nested deeper is made to break whoever reads it. */
export const MOST_DEPTH = 250;
/** A cell can say that it is thousands wide. */
const MOST_COLUMNS = 50;

const linkOf = (el: Element, base: string): string | null => {
  const u = URL.parse(el.getAttribute('href') ?? '', base);
  if (u === null || !/^https?:$/.test(u.protocol) || u.href.length > 2048) return null;
  return u.href.replaceAll(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
};

const spanOf = (cell: Element, name: string): number =>
  Math.min(MOST_COLUMNS, Math.max(1, Number(cell.getAttribute(name)) || 1));
const holdsBlock = (el: Element): boolean =>
  el.children.length > 0 &&
  el.querySelector('p,div,ul,ol,table,pre,h1,h2,h3,h4,blockquote,section,article') !== null;

/** A tree as Markdown with whole addresses. What only decorates is left out, for it costs and says nothing. */
export class Markdown {
  readonly #base: string;
  readonly #own: string;
  #out: string[] = [];

  constructor(base: string, own: string) {
    this.#base = base;
    this.#own = own;
  }

  static of(root: Element, base: string, own: string): string {
    const m = new Markdown(base, own);
    m.#block(root, 0);
    return m.#out
      .map((s) => s.replaceAll(/[ \t]+\n/g, '\n').trimEnd())
      .filter((s) => s.trim() !== '')
      .join('\n\n')
      .replaceAll(/\n{3,}/g, '\n\n')
      .replaceAll(')[', ') [');
  }

  /** The words of one line. */
  #inline(node: Node, depth: number): string {
    if (depth > MOST_DEPTH) return '';
    if (node.nodeType === 3) return (node.textContent ?? '').replaceAll(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const inner = (): string => [...el.childNodes].map((c) => this.#inline(c, depth + 1)).join('');
    switch (el.tagName) {
      case 'BR':
        return '\n';
      case 'IMG':
        return '';
      case 'CODE':
      case 'KBD':
        return /[`\n]/.test(el.textContent ?? '') ? (el.textContent ?? '') : `\`${el.textContent ?? ''}\``;
      case 'A': {
        const [text, url] = [inner(), linkOf(el, this.#base)];
        const words = text.replaceAll(/[[\]\n]/g, ' ').trim();
        // A place on this very page is no other address.
        if (words === '' || url === null || url.split('#')[0] === this.#own) return text;
        return `[${words}](${url})`;
      }
      default:
        return BLOCKS.has(el.tagName) ? ` ${inner()} ` : inner();
    }
  }

  #block(el: Element, depth: number): void {
    if (depth > MOST_DEPTH) return;
    const line = (): string =>
      this.#inline(el, depth)
        .replaceAll(/ *\n */g, '\n')
        .replaceAll(/ {2,}/g, ' ')
        .trim();
    const { tagName } = el;
    if (/^H[1-6]$/.test(tagName)) {
      const text = line().replaceAll('\n', ' ');
      if (text !== '') this.#out.push(`${'#'.repeat(Number(tagName[1]))} ${text}`);
      return;
    }
    switch (tagName) {
      case 'PRE':
        this.#out.push(`\`\`\`\n${(el.textContent ?? '').replaceAll('```', "'''").trimEnd()}\n\`\`\``);
        return;
      case 'UL':
      case 'OL':
        this.#out.push(this.#list(el, depth));
        return;
      case 'TABLE':
        return this.#table(el, depth);
      case 'BLOCKQUOTE': {
        const inner = this.#aside(el, depth);
        this.#out.push(inner.replaceAll(/^/gm, '> '));
        return;
      }
      default:
        this.#mixed(el, depth);
    }
  }
  /** Blocks as blocks, and the words between them as paragraphs. */
  #mixed(el: Element, depth: number): void {
    let words = '';
    const flush = (): void => {
      const text = words
        .replaceAll(/ *\n */g, '\n')
        .replaceAll(/ {2,}/g, ' ')
        .trim();
      if (text !== '') this.#out.push(text);
      words = '';
    };
    for (const c of el.childNodes) {
      const child = c as Element;
      if (c.nodeType === 1 && (BLOCKS.has(child.tagName) || holdsBlock(child))) {
        flush();
        this.#block(child, depth + 1);
      } else words += this.#inline(c, depth + 1);
    }
    flush();
  }
  /** What a part gives, taken out of the row. */
  #aside(el: Element, depth: number): string {
    const before = this.#out;
    this.#out = [];
    this.#mixed(el, depth + 1);
    const text = this.#out.join('\n\n');
    this.#out = before;
    return text;
  }
  #list(el: Element, depth: number): string {
    const items = [...el.children].map((li, i) => {
      const text = this.#aside(li, depth)
        .replaceAll(/\n{2,}/g, '\n')
        .replaceAll('\n', '\n  ');
      return text === '' ? '' : `${el.tagName === 'OL' ? `${i + 1}.` : '-'} ${text}`;
    });
    return items.filter((x) => x !== '').join('\n');
  }
  #table(el: Element, depth: number): void {
    const rows = [...el.querySelectorAll('tr')];
    const nested = el.querySelector('table') !== null;
    const cells = rows.map((r) => [...r.children].filter((c) => /^T[DH]$/.test(c.tagName)));
    // One column, or a table in a table, is there for the looks.
    if (nested || Math.max(0, ...cells.map((c) => c.length)) < 2) return this.#mixed(el, depth);
    const caption = el.querySelector('caption');
    if (caption !== null) this.#mixed(caption, depth + 1);
    const lines = this.#filled(cells, depth).map((c) => `| ${c.join(' | ')} |`);
    this.#out.push(lines.join('\n'));
  }
  /** Each cell at its column: one that covers several stands in all of them. */
  #filled(cells: readonly Element[][], depth: number): string[][] {
    const rows: string[][] = [];
    /** By column: what still reaches down into the next rows. */
    const down = new Map<number, { words: string; left: number }>();
    for (const row of cells) {
      if (row.length === 0) continue;
      const line: string[] = [];
      const fromAbove = (): void => {
        for (let d = down.get(line.length); d !== undefined; d = down.get(line.length)) {
          if (--d.left === 0) down.delete(line.length);
          line.push(d.words);
        }
      };
      fromAbove();
      for (const x of row) {
        const words = this.#inline(x, depth).replaceAll(/\s+/g, ' ').replaceAll('|', '/').trim();
        const [wide, high] = [spanOf(x, 'colspan'), spanOf(x, 'rowspan')];
        const isFull = line.length >= MOST_COLUMNS;
        for (let i = 0; i < wide && line.length < MOST_COLUMNS; i++) {
          if (high > 1) down.set(line.length, { words, left: high - 1 });
          line.push(words);
        }
        fromAbove();
        // A row that is wider by its own cells is no table of a person; its words stay all the same.
        if (isFull && wide === 1) line.push(words);
      }
      rows.push(line);
    }
    return rows;
  }
}
