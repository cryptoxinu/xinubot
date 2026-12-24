import { inflateRawSync } from 'node:zlib';
import { extname } from 'node:path';

/**
 * Files that load nothing from outside (S1). What a page asks for when it is opened tells its sender that it was, and
 * can carry what the bot has read. So a file made after reading something of others keeps no outward reference.
 */
const PAGES = new Set(['.html', '.htm', '.xhtml', '.svg', '.mht', '.mhtml']);
const OFFICE = new Set([
  '.docx',
  '.xlsx',
  '.pptx',
  '.docm',
  '.xlsm',
  '.pptm',
  '.dotx',
  '.odt',
  '.ods',
  '.odp',
]);

export const isPage = (path: string, text = ''): boolean =>
  PAGES.has(extname(path).toLowerCase()) ||
  /^\s*(?:<\?xml[^>]*>\s*)?(?:<!doctype\s+(?:html|svg)|<html|<svg)/i.test(text);
export const isOffice = (path: string): boolean => OFFICE.has(extname(path).toLowerCase());

/** Elements that load, run or change something by themselves, or that hide markup from a reader. */
const REFUSED = new Set(
  (
    'script iframe frame frameset object embed applet portal foreignobject animate animatemotion animatetransform set ' +
    'handler link base param template xmp plaintext noembed noframes noscript'
  ).split(' '),
);
/** Attributes that load by themselves. A link that somebody has to follow stays. */
const LOADS = new Set(
  (
    'src srcset poster background data action formaction manifest codebase archive classid longdesc lowsrc dynsrc ping ' +
    'imagesrcset srcdoc profile base'
  ).split(' '),
);
const LINKS = new Set(['a', 'area']);
const STAYS = /^\s*["']?(?:data:image\/(?!svg)[a-z0-9.+-]+[;,]|#)/i;
/** The browser itself holds to this, whatever was missed before. */
const POLICY =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'\">";

/**
 * The page without what it would load, and how many such things there were. It goes through the page once and writes it
 * anew from the pieces it understood, so no reader can find a tag in it that was not judged here.
 */
export function withoutOutward(page: string): { text: string; removed: number } {
  let removed = 0;
  const gone = (): '' => {
    removed++;
    return '';
  };
  const text = page.replaceAll('\0', '');
  const lower = text.toLowerCase();
  const upTo = (sign: string, from: number): number => {
    const found = lower.indexOf(sign, from);
    return found < 0 ? text.length : found + sign.length;
  };
  let out = '';
  for (let at = 0; at < text.length;) {
    const next = text.indexOf('<', at);
    out += text.slice(at, next < 0 ? text.length : next);
    if (next < 0) break;
    at = next;
    if (lower.startsWith('<!--', at)) at = upTo('-->', at + 4);
    else if (lower.startsWith('<!doctype html', at)) {
      out += '<!doctype html>';
      at = upTo('>', at);
    } else if (lower.startsWith('<!', at)) {
      // Entities stand between brackets, and one of them can name a file.
      const end = upTo('>', at);
      const own = text.slice(at, end).includes('[') && !lower.startsWith('<![cdata[', at);
      if (own) gone();
      at = own ? upTo(']', at) : end;
    } else if (lower.startsWith('<?', at)) {
      const end = upTo('>', at);
      out += lower.startsWith('<?xml ', at) ? text.slice(at, end) : gone();
      at = end;
    } else {
      const tag = tagAt(text, at);
      if (tag === null) {
        out += '&lt;';
        at++;
        continue;
      }
      at = tag.end;
      const name = tag.name.toLowerCase().replace(/^.*:/, '');
      if (REFUSED.has(name)) {
        if (!tag.closes) gone();
        if (name === 'script' && !tag.closes) at = upTo('>', upTo('</script', at));
      } else if (tag.closes) out += `</${tag.name}>`;
      else if (name === 'meta' && tag.attributes.some(([a]) => a.toLowerCase() === 'http-equiv')) gone();
      else {
        const kept = tag.attributes.flatMap(([a, value]) => attribute(name, a, value, gone));
        out += `<${tag.name}${kept.join('')}${tag.empty ? ' /' : ''}>`;
        if (name !== 'style' || tag.empty) continue;
        const end = lower.indexOf('</style', at);
        out += `${styles(text.slice(at, end < 0 ? text.length : end), gone).replaceAll('<', '')}</${tag.name}>`;
        at = end < 0 ? text.length : upTo('>', end);
      }
    }
  }
  return { text: withPolicy(out), removed };
}

function withPolicy(text: string): string {
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg/i.test(text)) return text;
  const start = /^\s*<!doctype html>/.exec(text)?.[0] ?? '';
  return `${start}${POLICY}${text.slice(start.length)}`;
}

interface Tag {
  name: string;
  closes: boolean;
  empty: boolean;
  attributes: [string, string | null][];
  end: number;
}
/** Reads a tag as a browser does. Null when this is only a sign in the text. One without an end takes all that follows. */
function tagAt(text: string, from: number): Tag | null {
  const closes = text[from + 1] === '/';
  let at = from + (closes ? 2 : 1);
  if (!/[a-z]/i.test(text[at] ?? '')) return null;
  const until = (stop: RegExp): string => {
    const start = at;
    while (at < text.length && !stop.test(text[at] ?? '')) at++;
    return text.slice(start, at);
  };
  const name = until(/[\s/>]/).replaceAll(/[^\w:.-]/g, '');
  const tag: Tag = { name, closes, empty: false, attributes: [], end: text.length };
  while (at < text.length) {
    until(/[^\s/]/);
    if (text[at] === '>') {
      tag.empty = text[at - 1] === '/';
      tag.end = at + 1;
      return tag;
    }
    const first = at++;
    until(/[\s/>=]/);
    const attribute = text.slice(first, at);
    const back = at;
    until(/\S/);
    if (text[at] !== '=') {
      at = back;
      tag.attributes.push([attribute, null]);
      continue;
    }
    at++;
    until(/\S/);
    const quote = text[at];
    let value: string;
    if (quote === '"' || quote === "'") {
      const end = text.indexOf(quote, at + 1);
      value = text.slice(at + 1, end < 0 ? text.length : end);
      at = end < 0 ? text.length : end + 1;
    } else value = until(/[\s>]/);
    tag.attributes.push([attribute, value]);
  }
  // It never ends, so a browser shows nothing of it.
  return { ...tag, attributes: [] };
}

function attribute(element: string, given: string, value: string | null, gone: () => ''): string[] {
  if (!/^[\w:.@-]+$/.test(given)) return [];
  const name = given.toLowerCase().replace(/^.*:/, '');
  if (value === null) return name.startsWith('on') ? [] : [` ${given}`];
  const plain = decoded(value);
  const link = LINKS.has(element) && name === 'href';
  const loads = LOADS.has(name) || (name === 'href' && !link);
  const runs = link && /^(?:javascript|data|vbscript):/i.test(plain.replaceAll(/[^!-~]/g, ''));
  if (name.startsWith('on') || runs || (loads && !STAYS.test(plain))) {
    gone();
    return [];
  }
  // In a drawing nearly any attribute can hold an address, as `fill` and `filter` do.
  const clean = loads || link ? plain : name === 'style' || /url/i.test(plain) ? styles(plain, gone) : plain;
  const signs: Readonly<Record<string, string>> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
  return [` ${given}="${clean.replaceAll(/[&"<>]/g, (c) => signs[c] ?? c)}"`];
}

/** Functions of a style that fetch what they name. */
const FETCHES = /(?:url|src|image|image-set|cross-fade|element|paint)\s*\(/gi;
/** Styles in which nothing is fetched, however the letters are written. A rule that would fetch says nothing now. */
function styles(css: string, gone: () => ''): string {
  if (!/[\\(@]|\/\*/.test(css)) return css;
  const pieces = css
    .replaceAll(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => character(Number.parseInt(hex, 16)))
    .replaceAll('\\', '')
    .split('/*');
  // What follows a comment that never ends is all comment.
  const text = pieces
    .map((p, n) => (n === 0 ? p : p.includes('*/') ? p.slice(p.indexOf('*/') + 2) : ''))
    .join('');
  return text
    .replaceAll(/@(?:import|font-face)/gi, () => `${gone()}@removed`)
    .replaceAll(FETCHES, (whole, at: number) =>
      STAYS.test(text.slice(text.indexOf('(', at) + 1, at + 60)) ? whole : `${gone()}removed(`,
    );
}

const NAMED: Readonly<Record<string, string>> = {
  ...{ colon: ':', sol: '/', tab: '\t', newline: '\n', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' },
  ...{ lpar: '(', rpar: ')', num: '#', semi: ';', comma: ',', period: '.', bsol: '\\' },
};
const character = (code: number): string => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');
const decoded = (value: string): string =>
  value.replaceAll(
    /&(?:#x([0-9a-f]{1,8})|#(\d{1,8})|([a-z]{1,10}));?/gi,
    (whole, hex?: string, number?: string, name?: string) =>
      hex !== undefined
        ? character(Number.parseInt(hex, 16))
        : number !== undefined
          ? character(Number(number))
          : (NAMED[(name ?? '').toLowerCase()] ?? whole),
  );

const MAX_PART = 20 * 1024 * 1024;
/**
 * Whether an office file names something outside that its program fetches when it is opened: a picture, a template, a
 * linked book. A plain link in the text stays. What cannot be read counts as one that does.
 */
export function officeLoads(data: Buffer): boolean {
  try {
    return [...parts(data)].some(({ name, text }) => {
      if (/\.rels$/i.test(name))
        return [...text.matchAll(/<Relationship\b[^>]*>/gi)].some(
          ([r]) => /TargetMode\s*=\s*["']External/i.test(r) && !/\/hyperlink["']/i.test(r),
        );
      // An open document: every address but that of a link in the text.
      return (
        /^(?:content|styles)\.xml$/i.test(name) &&
        [...text.matchAll(/<(?!text:a\b)[\w:-]+[^>]*xlink:href="(?:[a-z][a-z+.-]*:|\/\/)/gi)].length > 0
      );
    });
  } catch {
    return true;
  }
}

/** The parts of a zip file that hold relations, by its own list of contents. */
function* parts(data: Buffer): Generator<{ name: string; text: string }> {
  const end = data.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('no zip file');
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('a broken list');
    const method = data.readUInt16LE(at + 10);
    const size = data.readUInt32LE(at + 20);
    const nameLength = data.readUInt16LE(at + 28);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    const local = data.readUInt32LE(at + 42);
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    if (!/\.rels$|^content\.xml$|^styles\.xml$/i.test(name)) continue;
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error('packed in an unknown way');
    yield {
      name,
      text: (method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_PART })).toString('utf8'),
    };
  }
}
