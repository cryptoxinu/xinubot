import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import type { Read } from './extract-job.ts';
import type { Document, Element, Node } from './tree.ts';
import { visible } from './visible.ts';

/** Never seen by a reader of the page, or not text. */
const DROPPED =
  'script,style,noscript,template,iframe,frame,object,embed,svg,canvas,audio,video,map,link,input,select,textarea,' +
  'button,dialog:not([open]),[hidden]';
const AROUND = 'nav,footer,aside,[role="navigation"],[role="contentinfo"]';
const BLOCKS = new Set(
  (
    'ADDRESS ARTICLE ASIDE BLOCKQUOTE BODY DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM H1 H2 H3 H4 H5 ' +
    'H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TFOOT THEAD TR UL CENTER'
  ).split(' '),
);
/** A page that is nested deeper is made to break whoever reads it. */
const MOST_DEPTH = 250;
/** Beyond this even the parser takes too long. Tags that a page may leave open do not count. */
const MOST_OPEN = 5000;
const LEFT_OPEN = new Set(
  (
    'p li dt dd tr td th thead tbody tfoot option optgroup colgroup rp rt html head body ' +
    'area base br col embed hr img input link meta param source track wbr'
  ).split(' '),
);
const MOST_RULES = 2000;
/** So much of the body must be in the article that was found, or the body is what is read. */
const SHARE = 0.25;
const ENOUGH = 200;
const TITLE = 300;

/** Declarations that take a text out of sight, however they are spelled. */
export function hides(declarations: string): boolean {
  const d = new Map<string, string>();
  for (const part of declarations
    .toLowerCase()
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    .split(';')) {
    const at = part.indexOf(':');
    if (at > 0)
      d.set(
        part.slice(0, at).trim(),
        part
          .slice(at + 1)
          .replace('!important', '')
          .trim(),
      );
  }
  const is = (name: string, value: RegExp): boolean => value.test(d.get(name) ?? '');
  const none = /^[+-]?0*(?:\.0*)?0(?:\.0*)?(?:px|em|rem|pt|%|vw|vh)?$/;
  const away = /^-\d{3,}(?:\.\d+)?(?:px|em|rem|pt|%|vw|vh)$/;
  const paper = d.get('background-color') ?? d.get('background');
  return (
    is('display', /^none$/) ||
    is('visibility', /^(?:hidden|collapse)$/) ||
    is('content-visibility', /^hidden$/) ||
    is('opacity', /^(?:0*\.?0+|0?\.0\d*|0%)$/) ||
    (is('font-size', /^(?:0*(?:\.\d+)?|0*1(?:\.\d+)?)(?:px|pt|em|rem|%)?$/) &&
      !is('font-size', /^0*1(?:\.\d+)?(?:em|rem)?$/)) ||
    ['left', 'right', 'top', 'text-indent', 'margin-left', 'margin-top'].some((k) => is(k, away)) ||
    (is('overflow', /hidden|clip/) &&
      ['height', 'width', 'max-height', 'max-width'].some((k) => is(k, none))) ||
    is('clip-path', /^inset\((?:50|100)%\)$/) ||
    is('clip', /^rect\((?:0(?:px)?|1px)[,\s].*\)$/) ||
    is('transform', /scale\(0(?:\.0+)?\)/) ||
    is('color', /^(?:transparent|rgba\([^)]*,\s*0(?:\.0+)?\))$/) ||
    (paper !== undefined && d.get('color') === paper)
  );
}

/** The simple selectors of the page's own style sheets that hide what they name. */
function hiddenBy(css: string): string[] {
  const found: string[] = [];
  // Without the rules for a kind of screen or printer: those may never hold.
  const plain = css
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    .replaceAll(/@[^{;]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  let n = 0;
  for (const [, selectors = '', body = ''] of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (++n > MOST_RULES) break;
    if (!hides(body)) continue;
    for (const s of selectors.split(',')) {
      const one = s.trim();
      if (/^(?:[a-z][\w-]*)?(?:[.#][\w-]+)+$/i.test(one)) found.push(one);
    }
  }
  return found;
}

const linkOf = (el: Element, base: string): string | null => {
  const u = URL.parse(el.getAttribute('href') ?? '', base);
  if (u === null || !/^https?:$/.test(u.protocol) || u.href.length > 2048) return null;
  return u.href.replaceAll(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
};

/** A tree as Markdown with whole addresses. What only decorates is left out, for it costs and says nothing. */
class Markdown {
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
    const lines = cells
      .filter((c) => c.length > 0)
      .map(
        (c) =>
          `| ${c.map((x) => this.#inline(x, depth).replaceAll(/\s+/g, ' ').replaceAll('|', '/').trim()).join(' | ')} |`,
      );
    this.#out.push(lines.join('\n'));
  }
}
const treeOf = (html: string): Document => (parseHTML(html) as unknown as { document: Document }).document;
const holdsBlock = (el: Element): boolean =>
  el.children.length > 0 &&
  el.querySelector('p,div,ul,ol,table,pre,h1,h2,h3,h4,blockquote,section,article') !== null;

/** Every step of the reading takes longer with the depth, so that such a page would hold up the others. */
function hasTooManyOpen(html: string): boolean {
  let open = 0;
  for (const [, end, name = ''] of html.matchAll(/<(\/?)([a-z][\w-]*)/gi)) {
    if (LEFT_OPEN.has(name.toLowerCase())) continue;
    open = end === '' ? open + 1 : Math.max(0, open - 1);
    if (open > MOST_OPEN) return true;
  }
  return false;
}
function isTooDeep(root: Node | null): boolean {
  let level: Node[] = root === null ? [] : [root];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MOST_DEPTH) return true;
    level = level.flatMap((n) => [...n.childNodes]);
  }
  return false;
}

const sizeOf = (s: string): number => s.replaceAll(/\s+/g, '').length;

/** Whether the page itself says that the rest is for those who pay, in the words that search engines read. */
const isForPayers = (blocks: string[]): boolean =>
  blocks.some((b) => /"isAccessibleForFree"\s*:\s*(?:false|"false")/i.test(b));

/** The text of a page and what its card needs. `url` is where it was read. */
export function readHtml(html: string, url: string): Read {
  if (hasTooManyOpen(html)) throw new Error('nested too deep');
  const document = treeOf(
    /<html[\s>]/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`,
  );
  if (isTooDeep(document.body)) throw new Error('nested too deep');
  const all = (s: string): Element[] => [...document.querySelectorAll(s)];
  const meta = (...names: string[]): string => {
    for (const name of names) {
      const el = document.querySelector(`meta[property="${name}"],meta[name="${name}"]`);
      const content = visible(el?.getAttribute('content') ?? '')
        .replaceAll(/\s+/g, ' ')
        .trim();
      if (content !== '') return content;
    }
    return '';
  };
  const base = URL.parse(document.querySelector('base')?.getAttribute('href') ?? '', url)?.href ?? url;
  const at = (href: string | null | undefined): string | undefined => {
    const u = href === null || href === undefined || href === '' ? null : URL.parse(href, base);
    return u?.protocol === 'https:' || u?.protocol === 'http:' ? u.href : undefined;
  };
  const icon = at(
    ['apple-touch-icon', 'icon', 'shortcut icon']
      .map((rel) => document.querySelector(`link[rel="${rel}"]`)?.getAttribute('href'))
      .find((x) => x !== undefined && x !== null),
  );
  const picture = at(meta('og:image:secure_url', 'og:image', 'twitter:image'));
  const title = (
    meta('og:title') ||
    visible(document.querySelector('title')?.textContent ?? '')
      .replaceAll(/\s+/g, ' ')
      .trim()
  ).slice(0, TITLE);
  const scripts = all('script').filter((s) => !/json/.test(s.getAttribute('type') ?? '')).length;
  const payers = isForPayers(all('script[type="application/ld+json"]').map((s) => s.textContent ?? ''));
  const facts = {
    ...{ title, site: meta('og:site_name').slice(0, TITLE), scripts, payers },
    ...(icon === undefined ? {} : { icon }),
    ...(picture === undefined ? {} : { picture }),
  };

  const sheets = all('style').map((s) => s.textContent ?? '');
  for (const el of all(DROPPED)) el.remove();
  for (const el of all('[style]')) if (hides(el.getAttribute('style') ?? '')) el.remove();
  for (const s of hiddenBy(sheets.join('\n'))) for (const el of all(s)) el.remove();
  const { body } = document;
  if ((body as Element | null) === null) return { ...facts, text: '' };
  const own = url.split('#')[0] ?? url;
  const whole = (root: Element): string => visible(Markdown.of(root, base, own));

  let text = '';
  const copy = document.cloneNode(true);
  for (const el of copy.querySelectorAll(AROUND)) el.remove();
  const rest = whole(copy.body);
  const article = articleOf(document.cloneNode(true));
  if (article !== null) {
    const d = treeOf(`<!doctype html><html><body>${article}</body></html>`);
    const found = whole(d.body);
    if (sizeOf(found) >= ENOUGH && sizeOf(found) >= SHARE * sizeOf(rest)) text = found;
  }
  if (text === '') text = sizeOf(rest) >= ENOUGH ? rest : whole(body);
  return { ...facts, text };
}

function articleOf(d: Document): string | null {
  try {
    return new Readability(d, { charThreshold: ENOUGH, maxElemsToParse: 60_000 }).parse()?.content ?? null;
  } catch {
    return null; // too many elements, or a tree that it cannot make sense of: the body is read
  }
}
