import type { IncomingHttpHeaders } from 'node:http';

export type Unread = 'challenge' | 'refused' | 'needs_script' | 'paywall';

const MARKS =
  /<title>\s*(?:just a moment|attention required|access denied|verify(?:ing)? (?:that )?you are (?:a )?human|are you a (?:robot|human)|security check|robot check|please wait\.\.\.)|challenges\.cloudflare\.com|cdn-cgi\/challenge-platform\/h\/|captcha-delivery\.com|px-captcha|_Incapsula_Resource|awsWafCookieDomainList|geo\.captcha/i;
/** A page with more text than this has let us in, whatever it loads besides. */
const SHORT = 1500;

/** A site that wants to see a person first. */
export function isChallenge(headers: IncomingHttpHeaders, start: string, text: string | null): boolean {
  if (headers['cf-mitigated'] === 'challenge' || headers['x-datadome'] === 'protected') return true;
  return MARKS.test(start) && (text === null || text.length < SHORT);
}

/** What the status alone says: null when there may be a page. */
export function refusedBy(status: number): Unread | null {
  if (status === 402) return 'paywall';
  return [401, 403, 429, 451, 503].includes(status) ? 'refused' : null;
}

export type Kind = 'html' | 'pdf' | 'text';
const TEXTS =
  /^(?:text\/(?:plain|markdown|x-markdown|csv|xml|tab-separated-values|vtt|srt|x-srt|x-rst)|application\/(?:json|x-subrip|srt|xml|csv|yaml|x-ndjson|ld\+json)|[\w.-]+\/[\w.-]+\+(?:json|xml))$/;
/** Many sites send their feed as a page. */
const FEED =
  /^(?:\xef\xbb\xbf)?\s*(?:(?:<\?xml[^>]*>\s*)?(?:<\?[^>]*>\s*|<!--[\s\S]*?-->\s*)*<(?:rss|feed|rdf:RDF)[\s>]|\{[^{}[\]]*"https?:(?:\\?\/){2}(?:www\.)?jsonfeed\.org\\?\/version\\?\/)/i;
const HTML = /^(?:text\/html|application\/xhtml\+xml)$/;
const BINARY = [
  ...[
    'PK\x03\x04',
    '\x89PNG',
    'GIF8',
    '\xff\xd8\xff',
    '\x1f\x8b',
    '\x7fELF',
    'MZ',
    'Rar!',
    '7z\xbc\xaf',
    'OggS',
  ],
  ...['ID3', 'RIFF', '\xca\xfe\xba\xbe', '\xcf\xfa\xed\xfe', '\xd0\xcf\x11\xe0', 'BZh', '\x00asm', 'wOF'],
];

/** What it is, by what the site says and by its first bytes. Null when we cannot read it, or when the two disagree. */
export function kindOf(type: string | undefined, bytes: Uint8Array): Kind | null {
  const start = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  const [essence = ''] = (type ?? '')
    .toLowerCase()
    .split(';')
    .map((s) => s.trim());
  const isPdf = start.trimStart().startsWith('%PDF-');
  const vague = ['', 'application/octet-stream', 'binary/octet-stream'].includes(essence);
  if (essence === 'application/pdf' || (vague && isPdf)) return isPdf ? 'pdf' : null;
  if (isPdf || BINARY.some((b) => start.startsWith(b))) return null;
  const wide = /^(?:\xff\xfe|\xfe\xff)/.test(start) || /charset=\s*"?utf-16/i.test(type ?? '');
  if (start.includes('\0') && !wide) return null;
  if ((HTML.test(essence) || vague) && FEED.test(start)) return 'text';
  if (HTML.test(essence) || (vague && /^\s*(?:<!doctype html|<html)/i.test(start))) return 'html';
  return TEXTS.test(essence) ? 'text' : null;
}
export const charsetOf = (type: string | undefined): string | undefined =>
  /charset\s*=\s*["']?([\w:.-]{2,40})/i.exec(type ?? '')?.[1];
