import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { MOST_PARTS, MOST_TEXT, type Read } from './extract-job.ts';
import { MOST_DEPTH, Markdown } from './markdown.ts';
import { tagsIn } from './tags.ts';
import type { Document, Element, Node } from './tree.ts';
import { visible } from './visible.ts';

/** Never seen by a reader of the page, or not text. */
const DROPPED =
  'script,style,noscript,template,iframe,frame,object,embed,svg,canvas,audio,video,map,link,input,select,textarea,' +
  'button';
const HIDDEN = '[hidden],dialog:not([open])';
const MENU = 'nav,[role="navigation"]';
const EDGE = 'footer,aside,[role="contentinfo"]';
/** Of the edge of a page, so that a hundred addresses of shops do not hide the text. */
const MOST_EDGE = 2000;
const AROUND = 'nav,footer,aside,[role="navigation"],[role="contentinfo"]';
/**
 * A page with more is not read. Measured with 256 MB and seven kinds of pages: the costliest took 7 seconds at 60,000 on
 * a busy Mac, and ran out of memory at 90,000.
 */
export const MOST_ELEMENTS = 60_000;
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
const AUTHOR = 100;
const MOST_JSON = 200_000;
/** A label of a button up to so many words says what to press and nothing about the page. */
const LABEL_WORDS = 3;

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

const treeOf = (html: string): Document => (parseHTML(html) as unknown as { document: Document }).document;
/**
 * Looks at the tags before anything is built of them. Every step of the reading takes longer with the depth, and memory
 * with the number, and a program without memory just ends.
 */
function checkSize(html: string): void {
  let [open, elements] = [0, 0];
  for (const { name, kind } of tagsIn(html)) {
    if (kind !== 'closes' && ++elements > MOST_ELEMENTS) throw new Error('too many elements');
    if (kind === 'alone' || LEFT_OPEN.has(name)) continue;
    open = kind === 'opens' ? open + 1 : Math.max(0, open - 1);
    if (open > MOST_OPEN) throw new Error('nested too deep');
  }
}
function isTooDeep(root: Node | null): boolean {
  let level: Node[] = root === null ? [] : [root];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MOST_DEPTH) return true;
    level = level.flatMap((n) => [...n.childNodes]);
  }
  return false;
}

const wordsIn = (s: string | null): number => s?.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
const sizeOf = (s: string): number => s.replaceAll(/\s+/g, '').length;

/** Whether the page itself says that the rest is for those who pay, in the words that search engines read. */
const isForPayers = (blocks: string[]): boolean =>
  blocks.some((b) => /"isAccessibleForFree"\s*:\s*(?:false|"false")/i.test(b));

/** The selector is wrong, and not the page. */
export class NoSelector extends Error {}

/** The text of a page and what its card needs. `url` is where it was read; `select`: the places that are wanted. */
export function readHtml(html: string, url: string, select?: string): Read {
  checkSize(html);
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
  const about = [...all('script[type="application/ld+json"]')].flatMap((s) => factsIn(s.textContent ?? ''));
  const publishedAt = dayOf(
    meta('article:published_time', 'datePublished', 'date', 'dc.date', 'parsely-pub-date') ||
      (about.find((a) => a.date !== '')?.date ?? ''),
  );
  const named = [meta('author', 'article:author', 'parsely-author'), ...about.map((a) => a.author)];
  const author = named.find((a) => a !== '' && !/^https?:/i.test(a))?.slice(0, AUTHOR);
  const facts = {
    ...{ title, site: meta('og:site_name').slice(0, TITLE), scripts, payers },
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(author === undefined ? {} : { author }),
    ...(all('input[type="password"]').length > 0 ? { signIn: true } : {}),
    ...(icon === undefined ? {} : { icon }),
    ...(picture === undefined ? {} : { picture }),
  };

  const sheets = all('style').map((s) => s.textContent ?? '');
  for (const b of all('button')) if (saysMore(b)) asText(document, b);
  for (const cell of all('td,th'))
    if ((cell.textContent ?? '').trim() === '' && cell.querySelector('img,svg,picture') !== null)
      cell.textContent = '[picture]';
  for (const el of all(DROPPED)) el.remove();
  let hidden = 0;
  const hide = (el: Element): void => {
    // Menus that open at a touch are on most pages. What lay in something that is gone counts once.
    if (el.closest(MENU) === null && el.closest('html') !== null) hidden += wordsIn(el.textContent);
    el.remove();
  };
  for (const el of all(HIDDEN)) hide(el);
  for (const el of all('[style]')) if (hides(el.getAttribute('style') ?? '')) hide(el);
  for (const s of hiddenBy(sheets.join('\n'))) for (const el of all(s)) hide(el);
  const { body } = document;
  if ((body as Element | null) === null) return { ...facts, text: '' };
  const own = url.split('#')[0] ?? url;
  const whole = (root: Element): string => visible(Markdown.of(root, base, own));
  const parts = select === undefined ? undefined : partsOf(document, select, whole);
  const edges = all(EDGE).filter((el) => el.closest(MENU) === null);

  let text = '';
  const copy = document.cloneNode(true);
  for (const el of copy.querySelectorAll(AROUND)) el.remove();
  const rest = whole(copy.body);
  // What is found where little stands beside the menu and the footer is the menu.
  const article = sizeOf(rest) < ENOUGH ? null : articleOf(document.cloneNode(true));
  if (article !== null) {
    const d = treeOf(`<!doctype html><html><body>${article}</body></html>`);
    const found = whole(d.body);
    if (sizeOf(found) >= ENOUGH && sizeOf(found) >= SHARE * sizeOf(rest)) text = found;
  }
  const beside = text === '' ? 0 : Math.max(0, wordsIn(rest) - wordsIn(text));
  // With scripts, a menu and a footer alone are the frame of a page that is not there yet.
  const isAll = text === '' && sizeOf(rest) < ENOUGH && scripts === 0;
  if (text === '') text = isAll ? whole(body) : rest;
  const edge = isAll ? '' : edgeOf(edges.map(whole), text);
  return {
    ...{ ...facts, text },
    ...(parts === undefined ? {} : { parts }),
    ...(edge === '' ? {} : { edge }),
    ...(hidden === 0 ? {} : { hidden }),
    ...(beside === 0 ? {} : { beside }),
  };
}

/** What each of these places says to a reader of the page. One that says nothing is left out. */
function partsOf(d: Document, select: string, whole: (el: Element) => string): string[] {
  let found: Element[];
  try {
    found = [...d.querySelectorAll(select)];
  } catch {
    throw new NoSelector();
  }
  const parts: string[] = [];
  let left = MOST_TEXT;
  for (const el of found.slice(0, MOST_PARTS)) {
    const said = whole(el).trim().slice(0, left);
    if (said !== '') parts.push(said);
    left -= said.length;
    if (left <= 0) break;
  }
  return parts;
}

/** The lines at the foot and the side that say something, each once: not those that only lead somewhere. */
function edgeOf(parts: readonly string[], text: string): string {
  const says = (line: string): boolean =>
    /[\p{L}\p{N}]/u.test(line.replaceAll(/\[[^\]]*\]\([^)]*\)|^\d+\./g, ''));
  const lines = new Set(
    parts.flatMap((p) => p.split('\n')).filter((l) => says(l) && !text.includes(l.trim())),
  );
  return [...lines].join('\n').slice(0, MOST_EDGE);
}

/** A price or a question on a button is a part of the page. */
const saysMore = (button: Element): boolean =>
  /\d/.test(button.textContent ?? '') ||
  wordsIn(button.textContent) > LABEL_WORDS ||
  button.closest('h1,h2,h3,h4,h5,h6,summary,dt') !== null;
function asText(d: Document, el: Element): void {
  const span = d.createElement('span');
  const [style, css, id] = ['style', 'class', 'id'].map((name) => el.getAttribute(name));
  for (const [name, v] of Object.entries({ style, class: css, id }))
    if (v != null) span.setAttribute(name, v);
  if (el.getAttribute('hidden') !== null) span.setAttribute('hidden', '');
  span.append(' ', ...el.childNodes, ' ');
  el.replaceWith(span);
}

const dayOf = (said: string): string | undefined => {
  const at = Date.parse(said);
  if (Number.isNaN(at)) return undefined;
  const iso = new Date(at).toISOString();
  return /\d:\d/.test(said) ? iso : iso.slice(0, 'YYYY-MM-DD'.length);
};
/** When and by whom, in the words that search engines read. */
function factsIn(json: string): { date: string; author: string }[] {
  if (json.length > MOST_JSON) return [];
  let top: unknown;
  try {
    top = JSON.parse(json);
  } catch {
    return [];
  }
  const objects = (v: unknown): Record<string, unknown>[] =>
    (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'object' && x !== null) as Record<
      string,
      unknown
    >[];
  const line = (v: unknown): string =>
    typeof v === 'string' ? visible(v).replaceAll(/\s+/g, ' ').trim() : '';
  return objects(top)
    .flatMap((o) => [o, ...objects(o['@graph'])])
    .map((o) => ({
      date: line(o['datePublished']),
      author:
        line(o['author']) ||
        objects(o['author'])
          .map((a) => line(a['name']))
          .filter(Boolean)
          .join(', '),
    }));
}

function articleOf(d: Document): string | null {
  try {
    return new Readability(d, { charThreshold: ENOUGH, maxElemsToParse: 60_000 }).parse()?.content ?? null;
  } catch {
    return null; // too many elements, or a tree that it cannot make sense of: the body is read
  }
}
