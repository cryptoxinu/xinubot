import { Parser } from 'htmlparser2';
import { visible } from '../../web/fetch/visible.ts';
import { AS_USUAL, type Look, Sheets, isSeen, lookOf } from './styles.ts';
import type { Body } from './types.ts';

/** What a mail says to somebody who looks at it, as plain text. */
export interface Extracted {
  text: string;
  /** What it quotes or passes on. */
  quoted: string | null;
  /** So many texts were in it that no reader sees. */
  hidden: number;
  /** Pictures that lie somewhere else. None is ever loaded. */
  images: number;
}

export const HIDDEN_MARK = '[hidden text removed]';
/** In a mail made of pieces nobody needs to read it at each of them; `hidden` counts them all. */
const MOST_MARKS = 3;
const MOST_HTML = 3_000_000;
const MOST_ELEMENTS = 100_000;
/** So much of a mail is looked at. What a model gets of it is cut far below this, after the secrets went. */
export const MOST_LOOKED = 80_000;
const MOST_ADDRESS = 600;

const DROPPED = new Set([
  'script',
  'style',
  'title',
  'template',
  'object',
  'iframe',
  'svg',
  'math',
  'noembed',
]);
const LINES = new Set(
  (
    'address article aside blockquote center dd div dl dt fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr li main ' +
    'nav ol pre section table tr ul'
  ).split(' '),
);
/** With an empty line around them. */
const PARTS = new Set('p h1 h2 h3 h4 h5 h6 blockquote ul ol'.split(' '));
/** How mail programs mark what they quote. */
const QUOTE =
  /(?:^|\s)(?:gmail_quote(?:_container)?|gmail_extra|yahoo_quoted|protonmail_quote|zmail_extra|moz-forward-container|ms-outlook-mobile-reference-message)(?:\s|$)/i;
/** From here on everything is what stood below. */
const BELOW =
  /^(?:(?:x_)*divRplyFwdMsg|(?:x_)*appendonsend|OLK_SRC_BODY_SECTION|mail-editor-reference-message-container)$/i;
/** Outlook draws a line above the mail that it quotes, and says nothing else. */
const OUTLOOK_LINE = /border:\s*none;\s*border-top:\s*solid\s+#(?:e1e1e1|b5c4df)/i;

interface Frame {
  look: Look;
  quoted: boolean;
  dropped: boolean;
  pre: boolean;
  link: { href: string; from: number; into: Lines } | null;
}

/** A text that grows line by line. */
class Lines {
  #text = '';
  #due = 0;
  #space = false;
  get length(): number {
    return this.#text.length;
  }
  get isFull(): boolean {
    return this.#text.length >= MOST_LOOKED;
  }
  since(from: number): string {
    return this.#text.slice(from);
  }
  /** Ends the line; `n` 2 leaves an empty one. */
  end(n: 1 | 2): void {
    if (this.#text !== '') this.#due = Math.max(this.#due, n);
    this.#space = false;
  }
  add(given: string, pre = false): void {
    if (this.isFull) return;
    // One piece can be as long as the whole mail.
    const s = given.slice(0, 2 * MOST_LOOKED);
    const plain = pre ? s.replaceAll(/\r\n?/g, '\n') : s.replaceAll(/[\s\u00a0]+/g, ' ');
    const text = pre ? plain : plain.trimStart();
    if (text === '') {
      this.#space ||= plain !== '';
      return;
    }
    const gap =
      this.#due > 0
        ? '\n'.repeat(this.#due)
        : (this.#space || text !== plain) && this.#text !== ''
          ? ' '
          : '';
    this.#text += (gap + (pre ? text : text.trimEnd())).slice(0, MOST_LOOKED - this.#text.length);
    [this.#due, this.#space] = [0, !pre && text !== text.trimEnd()];
  }
  done(): string {
    return this.#text
      .replaceAll(/[ \t]+\n/g, '\n')
      .replaceAll(/\n{3,}/g, '\n\n')
      .trim();
  }
}

export function readBody(body: Body): Extracted {
  const html = body.html === null || body.html.trim() === '' ? null : ofHtml(body.html);
  // What the owner sees is the page. The plain form beside it can say something else.
  const read =
    html !== null && (html.text !== '' || html.quoted !== null || body.text === null) ? html : null;
  const { text, quoted, hidden, images } = read ?? { ...ofText(body.text ?? ''), images: 0 };
  const split = splitQuoted(text);
  const rest = [split.quoted, quoted].filter((q) => q !== null && q !== '').join('\n\n');
  return { ...{ text: split.text, hidden, images }, quoted: rest === '' ? null : rest };
}
function ofText(given: string): { text: string; quoted: null; hidden: number } {
  const text = visible(given.slice(0, MOST_HTML));
  // The mark at the front of a file and a soft hyphen hide nothing.
  const hidden = /[\u200b\u2060-\u206f\u{e0000}-\u{e0fff}]/u.test(given) ? 1 : 0;
  const lines = text
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/[^\P{Cc}\n\t]/gu, '')
    .slice(0, MOST_LOOKED);
  return { ...{ text: lines.replaceAll(/\n{3,}/g, '\n\n').trim(), quoted: null }, hidden };
}

/**
 * One pass over the tags, with a stack and no tree: its time and its memory grow with the mail and no faster, whatever a
 * stranger has nested in it.
 */
function ofHtml(html: string): Extracted {
  const sheets = new Sheets(html);
  const [own, below] = [new Lines(), new Lines()];
  const top: Frame = { look: AS_USUAL, quoted: false, dropped: false, pre: false, link: null };
  const stack: Frame[] = [top];
  let [hidden, images, elements, marks] = [0, 0, 0, 0];
  let [isBelow, inHidden, unseen] = [false, false, false];
  const now = (): Frame => stack.at(-1) ?? top;
  const into = (f: Frame): Lines => (f.quoted || isBelow ? below : own);
  const removed = (f: Frame): void => {
    // A text in several elements beside each other is one.
    if (inHidden) return;
    inHidden = true;
    hidden += 1;
    if (++marks <= MOST_MARKS) into(f).add(` ${HIDDEN_MARK} `);
  };

  const parser = new Parser(
    {
      onopentag(name, at) {
        elements += 1;
        const above = now();
        const css = `${sheets.of(name, at['id'], at['class'])};${at['style'] ?? ''}`;
        const isGone = at['hidden'] !== undefined;
        const colours = {
          ...(at['bgcolor'] === undefined ? {} : { bgcolor: at['bgcolor'] }),
          ...(name === 'font' && at['color'] !== undefined ? { color: at['color'] } : {}),
        };
        const look = lookOf(above.look, isGone ? `${css};display:none` : css, colours);
        if (BELOW.test(at['id'] ?? '') || OUTLOOK_LINE.test(at['style'] ?? '')) isBelow = true;
        const isCited = name === 'blockquote' && /^cite$/i.test(at['type'] ?? '');
        const f: Frame = {
          look,
          quoted: above.quoted || isCited || QUOTE.test(at['class'] ?? ''),
          dropped: above.dropped || DROPPED.has(name),
          pre: above.pre || name === 'pre' || name === 'textarea',
          link: null,
        };
        stack.push(f);
        if (f.dropped) return;
        const out = into(f);
        if (name === 'br') out.end(1);
        else if (PARTS.has(name)) out.end(2);
        else if (LINES.has(name)) out.end(1);
        else if (name === 'td' || name === 'th') out.add(' ');
        if (name === 'li' && isSeen(look)) out.add('- ');
        if (name === 'a' && at['href'] !== undefined)
          f.link = { href: at['href'], from: out.length, into: out };
        if (name === 'img') {
          const isFar = /^\s*(?:https?:)?\/\//i.test(at['src'] ?? '');
          images += isFar ? 1 : 0;
          const alt = visible(at['alt'] ?? '').trim();
          const isDot =
            /^[01](?:px)?$/.test((at['width'] ?? '').trim()) ||
            /^[01](?:px)?$/.test((at['height'] ?? '').trim());
          if (alt !== '' && isSeen(look) && !isDot) out.add(`[picture: ${alt.slice(0, 300)}]`);
        }
      },
      ontext(given) {
        const f = now();
        if (f.dropped) return;
        if (given.trim() === '') return into(f).add(given, f.pre);
        if (!isSeen(f.look)) return removed(f);
        const text = visible(given);
        unseen ||= /[\u200b\u2060-\u206f\u{e0000}-\u{e0fff}]/u.test(given);
        if (text.trim() !== '') inHidden = false;
        into(f).add(text, f.pre);
      },
      oncomment(text) {
        // What only one mail program reads is a part of the page there, and its tags say nothing here.
        if (/\p{L}{2}/u.test(text) && !/^\s*\[if|^\s*<!\[endif|^\s*\[endif/i.test(text) && !now().dropped)
          removed(now());
      },
      onclosetag(name) {
        const f = stack.length > 1 ? stack.pop() : undefined;
        if (f === undefined || f.dropped) return;
        if (f.link !== null && isSeen(f.look)) addressOf(f.link);
        if (PARTS.has(name)) into(f).end(2);
        else if (LINES.has(name)) into(f).end(1);
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false },
  );
  // In pieces, so that a mail which is too large ends where its limit is met.
  const all = html.slice(0, MOST_HTML);
  for (let at = 0; at < all.length && elements < MOST_ELEMENTS && !(own.isFull && below.isFull); at += 65_536)
    parser.write(all.slice(at, at + 65_536));
  parser.end();
  const [text, quoted] = [own.done(), below.done()];
  return { ...{ text, images }, quoted: quoted === '' ? null : quoted, hidden: hidden + (unseen ? 1 : 0) };
}

/** Behind the words of a link, where it really leads: what it says of itself is the sender's to write. */
function addressOf({ href, from, into }: NonNullable<Frame['link']>): void {
  const said = into.since(from).trim();
  const url = URL.parse(visible(href).trim());
  if (url === null) return;
  if (url.protocol === 'mailto:' || url.protocol === 'tel:') {
    const to = safeDecoded(url.pathname);
    if (to !== '' && !said.includes(to)) into.add(` (${to})`);
    return;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  const real = url.href;
  const bare = (s: string): string =>
    s
      .replace(/^https?:\/\//i, '')
      .replace(/\/$/, '')
      .toLowerCase();
  if (bare(said) === bare(real)) return;
  const shown = real.length <= MOST_ADDRESS ? real : `${url.origin}/ [${real.length} characters more]`;
  into.add(said === '' ? ` ${shown}` : ` (${shown})`);
}
function safeDecoded(s: string): string {
  try {
    return visible(decodeURIComponent(s)).trim();
  } catch {
    return visible(s).trim();
  }
}

// -- What a mail quotes, where nothing but its words says so

const MARK =
  /^\s*(?:_{10,}|-{3,}\s?(?:original message|forwarded message|ursprüngliche nachricht|weitergeleitete nachricht|message d'origine|mensaje original|messaggio originale|oorspronkelijk bericht|mensagem original)\s?-{3,}|begin forwarded message ?:|anfang der weitergeleiteten nachricht ?:)\s*$/iu;
const WROTE =
  /^\s*(?:on|am|el|le|il|op|em|den|a|no) .{5,300}(?:wrote|schrieb|escribió|a écrit|ha scritto|schreef|escreveu|skrev)(?: .{1,120})? ?:\s*$/iu;
const SENDER = /^\s*\*?(?:from|von|de|da|van|från|fra) ?:\*? ?\S/i;
const FIELD =
  /^\s*\*?(?:sent|date|to|subject|gesendet|datum|an|betreff|enviado|enviada|fecha|data|para|asunto|assunto|envoyé|à|objet|inviato|oggetto|verzonden|aan|onderwerp) ?:\*? ?\S/i;

const isMarked = (line: string): boolean => /^\s{0,3}>/.test(line);
/** Whether the mail that is quoted begins at this line, in the ways in which mail programs write it. */
function begins(lines: readonly string[], i: number): boolean {
  const [here = '', next = '', third = '', fourth = ''] = lines.slice(i, i + 4);
  if (MARK.test(here) || WROTE.test(here)) return true;
  // A long "On … wrote:" is broken into lines, and has a date in it or what it quotes right below.
  const isHead = /\d/.test(`${here}${next}`) || [third, fourth].some(isMarked);
  if (/^\s*\p{L}/u.test(here) && isHead && here.length < 200) {
    if (WROTE.test(`${here} ${next.trim()}`) || WROTE.test(`${here} ${next.trim()} ${third.trim()}`))
      return true;
  }
  const rest = [next, third, fourth].filter((l) => l.trim() !== '');
  return SENDER.test(here) && rest.slice(0, 2).some((l) => FIELD.test(l));
}
/** An answer below or between what it quotes stays; everything behind the head of another mail goes. */
export function splitQuoted(text: string): { text: string; quoted: string | null } {
  const lines = text.split('\n');
  const [kept, gone]: [string[], string[]] = [[], []];
  let at = 0;
  for (; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    if (isMarked(line)) gone.push(line);
    else if (begins(lines, at)) {
      // With marked lines right behind it, it is the head of those alone.
      const head = headOf(lines, at);
      if (!lines.slice(head, head + 3).some(isMarked)) break;
      gone.push(...lines.slice(at, head));
      at = head - 1;
    } else kept.push(line);
  }
  gone.push(...lines.slice(at));
  const [own, quoted] = [kept, gone].map((l) =>
    l
      .join('\n')
      .replaceAll(/\n{3,}/g, '\n\n')
      .trim(),
  );
  return { text: own ?? '', quoted: quoted === undefined || quoted === '' ? null : quoted };
}
/** The line behind the head of a quote. */
function headOf(lines: readonly string[], from: number): number {
  for (let at = from; at < Math.min(lines.length, from + 4); at += 1)
    if (/:\s*$/.test(lines[at] ?? '')) return at + 1;
  return from + 1;
}
