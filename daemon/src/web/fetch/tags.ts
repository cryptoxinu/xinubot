/** Within these a tag that ends in `/>` is closed, and anywhere else the slash says nothing. */
const FOREIGN = new Set(['svg', 'math']);
/** Within these, inside a picture, HTML begins again. */
const HTML_AGAIN = new Set(['foreignobject', 'desc', 'annotation-xml']);
/** Nobody nests pictures so deep. Beyond it a slash says nothing, which counts more and not less. */
const MOST_NESTED = 100;
/** What stands in these is no tag, up to their end. The parser holds the same five. */
const RAW = new Map(
  ['script', 'style', 'title', 'textarea', 'xmp'].map((n) => [n, new RegExp(`</${n}[\\s>]`, 'gi')]),
);

export interface Tag {
  /** In small letters. A comment is `!--`. */
  name: string;
  kind: 'opens' | 'closes' | 'alone';
}

/**
 * The tags of a page in their order, as the parser will find them, in one pass and without building anything. A page can
 * be made so that a few are missed; the limits of the program that reads it hold for that one.
 */
export function* tagsIn(html: string): Generator<Tag> {
  const name = /<(\/?)([a-z][^\s/>]*)/iy;
  const within: string[] = [];
  let at = 0;
  while ((at = html.indexOf('<', at)) >= 0) {
    if (html.startsWith('<!--', at)) {
      yield { name: '!--', kind: 'alone' };
      const end = html.indexOf('-->', at + 2);
      if (end < 0) return;
      at = end + 3;
      continue;
    }
    if (html[at + 1] === '!' || html[at + 1] === '?') {
      at = html.indexOf('>', at);
      if (at < 0) return;
      continue;
    }
    name.lastIndex = at;
    const found = name.exec(html);
    if (found === null) {
      at += 1;
      continue;
    }
    const tag = (found[2] ?? '').toLowerCase();
    const end = endOf(html, name.lastIndex);
    if (end < 0) return;
    at = end + 1;
    if (found[1] === '/') {
      const last = within.lastIndexOf(tag);
      if (last >= 0) within.length = last;
      yield { name: tag, kind: 'closes' };
      continue;
    }
    const hasSlash = isSelfClosed(html, end);
    if (hasSlash && FOREIGN.has(within.at(-1) ?? '')) {
      yield { name: tag, kind: 'alone' };
      continue;
    }
    if ((FOREIGN.has(tag) || (within.length > 0 && HTML_AGAIN.has(tag))) && within.length < MOST_NESTED)
      within.push(tag);
    yield { name: tag, kind: 'opens' };
    const close = hasSlash ? undefined : RAW.get(tag);
    if (close === undefined) continue;
    close.lastIndex = at;
    const over = close.exec(html);
    if (over === null) return;
    at = over.index;
  }
}

/** Where the tag ends whose name ends at `from`: a `>` in a value with quotes does not end it. */
function endOf(html: string, from: number): number {
  const sign = /[>"']/g;
  sign.lastIndex = from;
  for (let m = sign.exec(html); m !== null; m = sign.exec(html)) {
    if (m[0] === '>') return m.index;
    let before = m.index - 1;
    while (before > from && /\s/.test(html[before] ?? '')) before -= 1;
    if (html[before] !== '=') continue;
    const close = html.indexOf(m[0], m.index + 1);
    if (close < 0) return -1;
    sign.lastIndex = close + 1;
  }
  return -1;
}
/** `<path/>` and `<path d="M0"/>`, but not `<path d=M0/>`, whose slash belongs to the value. */
function isSelfClosed(html: string, end: number): boolean {
  if (html[end - 1] !== '/') return false;
  let at = end - 2;
  while (!/[\s"'=<]/.test(html[at] ?? '<')) at -= 1;
  return html[at] !== '=';
}
