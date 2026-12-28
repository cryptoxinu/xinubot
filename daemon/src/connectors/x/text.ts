import type { XLink, XPostView } from '@xinu/proto';
import { parse } from 'tldts';

/** What X lets a program put into one post. */
export const MOST_SIGNS = 280;
export const MOST_PICTURES = 20;
const LINK_SIGNS = 23;

// X permits punctuation and non-ASCII words immediately before an explicit scheme.
// A following Japanese word does not extend an ASCII suffix such as ".org".
const LINK =
  /(?:(?<![a-z0-9@＠$#＃\ufffe\ufeff\uffff])https?:\/\/|(?<![\p{L}\p{N}_@＠$#＃./-]))(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:xn--[a-z0-9-]+|[a-z]{2,}|\p{L}{2,})(?::\d{1,5})?(?:[/?#]\S*)?/giu;
const NAME = /(?<![\p{L}\p{N}_@/.])@([A-Za-z0-9_]{1,15})(?![A-Za-z0-9_@])/gu;
const CASHTAG = /(?<![\p{L}\p{N}_$])\$[A-Za-z]{1,6}(?:[._][A-Za-z]{1,2})?(?![\p{L}\p{N}_])/gu;
/** Letters that X counts as one sign. Every other one counts as two. */
const SINGLE = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
] as const;
const EMOJI = /\p{Emoji_Presentation}|\p{Regional_Indicator}|\ufe0f|\u20e3/u;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

interface Found extends XLink {
  at: number;
}
/** The links of a text as X makes them, also those that are written without "https". */
function linksOf(text: string): Found[] {
  return [...text.matchAll(LINK)].flatMap((m) => {
    // A full stop or a bracket behind an address belongs to the sentence.
    const found = m[0].replace(/[.,;:!?'"”’)\]}>]+$/u, '');
    const url = /^https?:/i.test(found) ? found : `https://${found}`;
    const host = URL.canParse(url) ? new URL(url).hostname : '';
    const { isIcann, domain } = parse(host);
    if (host === '' || domain === null || isIcann !== true) return [];
    return [{ text: found, host, at: m.index }];
  });
}
function weightOf(text: string): number {
  let all = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (EMOJI.test(segment)) all += 2;
    else
      for (const sign of segment) {
        const code = sign.codePointAt(0) ?? 0;
        all += SINGLE.some(([from, to]) => code >= from && code <= to) ? 1 : 2;
      }
  }
  return all;
}

export type Looks = Omit<XPostView, 'state' | 'url'>;
/** One post as X counts and marks it. */
export function looksOf(given: string): Looks {
  const text = given.normalize('NFC');
  const links = linksOf(text);
  let rest = '';
  let end = 0;
  for (const { at, text: link } of links) {
    rest += text.slice(end, at);
    end = at + link.length;
  }
  rest += text.slice(end);
  const each = (re: RegExp): string[] => [...new Set([...rest.matchAll(re)].map((m) => m[0]))];
  return {
    ...{ text: given, length: weightOf(rest) + links.length * LINK_SIGNS, limit: MOST_SIGNS },
    links: links.map(({ text: t, host }) => ({ text: t, host })),
    ...{ names: each(NAME), cashtags: each(CASHTAG) },
  };
}
/** A post with one costs more than ten times as much. */
export const hasLink = (text: string): boolean =>
  linksOf(text.normalize('NFC')).length > 0 || /https?:\/\/\S+/i.test(text);

/** What X would refuse for certain, in words for the owner. Null: nothing. */
export function wouldRefuse(p: Looks, pictures: number): string | null {
  if (p.length > p.limit) return `X takes ${p.limit} signs in one post, and this one has ${p.length}`;
  if (p.cashtags.length > 1) return `X takes one cashtag in a post, and this one has ${p.cashtags.length}`;
  if (pictures > MOST_PICTURES) return `X takes ${MOST_PICTURES} pictures, and there are ${pictures}`;
  return null;
}
/** Whom it names beside those who are in the conversation. X may refuse that, and the owner may try. */
export function namesOthers(p: Looks, inIt: readonly string[]): string | null {
  const known = new Set(inIt.map((h) => h.replace(/^@/, '').toLowerCase()));
  const others = p.names.filter((n) => !known.has(n.slice(1).toLowerCase()));
  return others.length === 0
    ? null
    : `X may refuse this: it names ${others.join(', ')}, who ${others.length === 1 ? 'is' : 'are'} not in the conversation.`;
}
