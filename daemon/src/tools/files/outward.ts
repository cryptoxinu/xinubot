import { extname } from 'node:path';
import { gains } from './gains.ts';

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
/** What a page of the bot's own may hold beside that: scripts that stand in it, and what they need to be read. */
const OF_SCRIPTS = new Set(['script', 'template', 'noscript']);
/** The browser itself holds to this, whatever was missed before. */
const policy = (more: string): string =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:${more} style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'">`;
const POLICY = policy(';');
/** Scripts run, and reach nobody: they can load nothing, send nothing, and take the reader nowhere by themselves. */
const WITH_SCRIPTS = `${policy(" blob:; script-src 'unsafe-inline'; media-src data: blob:; webrtc 'block';")}<script>(() => {
  const { apply, getOwnPropertyDescriptor: described } = Reflect;
  const stop = Event.prototype.preventDefault;
  const isAsked = self.NavigateEvent && described(NavigateEvent.prototype, 'userInitiated').get;
  const isInside = self.NavigateEvent && described(NavigateEvent.prototype, 'hashChange').get;
  self.navigation?.addEventListener('navigate', (e) => {
    if (!apply(isAsked, e, []) && !apply(isInside, e, [])) apply(stop, e, []);
  });
  Object.defineProperty(self, 'open', { value: () => null });
})()</script>`;
/** Whether it is one of those already, which holds to that from its first line on, whoever changed it since. */
export const isQuiet = (page: string): boolean =>
  page.replace(/^\s*<!doctype html>/i, '').startsWith(WITH_SCRIPTS);
const isDrawing = (text: string): boolean => /^\s*(?:<\?xml[^>]*>\s*)?<svg/i.test(text);

export interface Cleaned {
  text: string;
  /** How many things were taken out. */
  removed: number;
}
/**
 * The page without what it would load, and how many such things there were. It goes through the page once and writes it
 * anew from the pieces it understood, so no reader can find a tag in it that was not judged here. `keepsScripts`: the bot
 * wrote it for the owner, so what runs in it stays, and reaches nothing outside.
 */
export function withoutOutward(page: string, o: { keepsScripts?: boolean } = {}): Cleaned {
  const { text, taken } = cleaned(page, o.keepsScripts === true && !isDrawing(page));
  return { text, removed: taken.length };
}
/** Whether a page loads or runs something that it did not before. */
export const gainsOutward = (was: string, is: string): boolean =>
  gains(cleaned(was, false).taken, cleaned(is, false).taken);

function cleaned(page: string, keepsScripts: boolean): { text: string; taken: string[] } {
  const taken: string[] = [];
  const gone = (what: string): '' => {
    taken.push(what);
    return '';
  };
  // What was put before it the last time is no part of the page.
  const text = page.replaceAll('\0', '').replaceAll(WITH_SCRIPTS, '').replaceAll(POLICY, '');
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
      if (own) gone(text.slice(at, end));
      at = own ? upTo(']', at) : end;
    } else if (lower.startsWith('<?', at)) {
      const end = upTo('>', at);
      out += lower.startsWith('<?xml ', at) ? text.slice(at, end) : gone(text.slice(at, end));
      at = end;
    } else {
      const tag = tagAt(text, at);
      if (tag === null) {
        out += '&lt;';
        at++;
        continue;
      }
      const from = at;
      at = tag.end;
      const name = tag.name.toLowerCase().replace(/^.*:/, '');
      const isLoaded = tag.attributes.some(([a]) => /^(?:src|(?:.*:)?href)$/i.test(a));
      const runs = keepsScripts && OF_SCRIPTS.has(name) && !isLoaded;
      if (REFUSED.has(name) && !runs) {
        if (name === 'script' && !tag.closes) at = upTo('>', upTo('</script', at));
        if (!tag.closes) gone(text.slice(from, at));
      } else if (name === 'script' && !tag.closes) {
        // To its end it is no markup. One that never ends does not run.
        at = upTo('>', upTo('</script', at));
        const whole = text.slice(from, at);
        out += /<\/script\s*>$/i.test(whole) ? whole : gone(whole);
      } else if (tag.closes) out += `</${tag.name}>`;
      else if (name === 'meta' && tag.attributes.some(([a]) => a.toLowerCase() === 'http-equiv'))
        gone(text.slice(from, at));
      else {
        const kept = tag.attributes.flatMap(([a, value]) =>
          attribute(name, a, value, { gone, keepsScripts }),
        );
        out += `<${tag.name}${kept.join('')}${tag.empty ? ' /' : ''}>`;
        if (name !== 'style' || tag.empty) continue;
        const end = lower.indexOf('</style', at);
        out += `${styles(text.slice(at, end < 0 ? text.length : end), gone).replaceAll('<', '')}</${tag.name}>`;
        at = end < 0 ? text.length : upTo('>', end);
      }
    }
  }
  return { text: withPolicy(out, keepsScripts ? WITH_SCRIPTS : POLICY), taken };
}

function withPolicy(text: string, first: string): string {
  if (isDrawing(text)) return text;
  const start = /^\s*<!doctype html>/.exec(text)?.[0] ?? '';
  return `${start}${first}${text.slice(start.length)}`;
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

type Gone = (what: string) => '';
function attribute(
  element: string,
  given: string,
  value: string | null,
  { gone, keepsScripts }: { gone: Gone; keepsScripts: boolean },
): string[] {
  if (!/^[\w:.@-]+$/.test(given)) return [];
  const name = given.toLowerCase().replace(/^.*:/, '');
  if (value === null) return name.startsWith('on') ? [] : [` ${given}`];
  const plain = decoded(value);
  const link = LINKS.has(element) && name === 'href';
  const loads = LOADS.has(name) || (name === 'href' && !link);
  const runs = link && /^(?:javascript|data|vbscript):/i.test(plain.replaceAll(/[^!-~]/g, ''));
  const isRun = name.startsWith('on') || (runs && /^\s*javascript:/i.test(plain));
  if (isRun && keepsScripts) return [` ${given}="${escaped(plain)}"`];
  if (isRun || runs || (loads && !STAYS.test(plain))) {
    gone(`${given}=${plain}`);
    return [];
  }
  // In a drawing nearly any attribute can hold an address, as `fill` and `filter` do.
  const clean = loads || link ? plain : name === 'style' || /url/i.test(plain) ? styles(plain, gone) : plain;
  return [` ${given}="${escaped(clean)}"`];
}
const SIGNS: Readonly<Record<string, string>> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
const escaped = (value: string): string => value.replaceAll(/[&"<>]/g, (c) => SIGNS[c] ?? c);

/** Functions of a style that fetch what they name. */
const FETCHES = /(?:url|src|image|image-set|cross-fade|element|paint)\s*\(/gi;
/** Styles in which nothing is fetched, however the letters are written. A rule that would fetch says nothing now. */
function styles(css: string, gone: Gone): string {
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
    .replaceAll(/@(?:import|font-face)/gi, () => `${gone(css)}@removed`)
    .replaceAll(FETCHES, (whole, at: number) =>
      STAYS.test(text.slice(text.indexOf('(', at) + 1, at + 60)) ? whole : `${gone(css)}removed(`,
    );
}

const NAMED: Readonly<Record<string, string>> = {
  ...{ colon: ':', sol: '/', tab: '\t', newline: '\n', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' },
  ...{ lpar: '(', rpar: ')', num: '#', semi: ';', comma: ',', period: '.', bsol: '\\' },
};
const character = (code: number): string => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');
/** The signs of a value that is written as codes. */
export const decoded = (value: string): string =>
  value.replaceAll(
    /&(?:#x([0-9a-f]{1,8})|#(\d{1,8})|([a-z]{1,10}));?/gi,
    (whole, hex?: string, number?: string, name?: string) =>
      hex !== undefined
        ? character(Number.parseInt(hex, 16))
        : number !== undefined
          ? character(Number(number))
          : (NAMED[(name ?? '').toLowerCase()] ?? whole),
  );
