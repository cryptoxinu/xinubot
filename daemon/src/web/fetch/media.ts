import type { Element } from './tree.ts';

/** What a page offers of a recording: its words with times, or the recording itself. */
export interface PageMedia {
  is: 'words' | 'sound';
  url: string;
  language?: string;
  /** The words were written down by a program of the site. */
  byProgram?: true;
}
/** So many of one page at most. */
export const MOST_MEDIA = 24;

const SOUND = /\.(?:mp3|m4a|m4b|aac|wav|flac|aiff?|caf|mp4|m4v|mov)$/i;
const WORDS = /\.(?:vtt|srt)$/i;
/** Undefined for an address whose ending says nothing. */
export const mediaByName = (url: string): PageMedia['is'] | undefined => {
  const path = URL.parse(url)?.pathname ?? '';
  return SOUND.test(path) ? 'sound' : WORDS.test(path) ? 'words' : undefined;
};
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;
const languageOf = (given: string | null | undefined): { language?: string } =>
  given != null && LANGUAGE.test(given) ? { language: given } : {};

const TRACKS = '"captionTracks":';
/** Longer than any list of captions that there is. */
const MOST_LIST = 200_000;

/** The captions that a player is told of in a script of its page. */
function tracksIn(script: string): PageMedia[] {
  const start = script.indexOf(TRACKS);
  const list = start < 0 ? null : listAt(script, start + TRACKS.length);
  if (list === null) return [];
  let tracks: unknown;
  try {
    tracks = JSON.parse(list);
  } catch {
    return [];
  }
  return (tracks as Record<string, unknown>[]).flatMap((t): PageMedia[] => {
    const u = typeof t?.['baseUrl'] === 'string' ? URL.parse(t['baseUrl']) : null;
    if (u?.protocol !== 'https:') return [];
    // The form that can be read. A player asks for one of its own.
    u.searchParams.set('fmt', 'vtt');
    const language = typeof t['languageCode'] === 'string' ? t['languageCode'] : undefined;
    return [
      {
        ...{ is: 'words', url: u.href, ...languageOf(language) },
        ...(t['kind'] === 'asr' ? { byProgram: true } : {}),
      },
    ];
  });
}
/** The JSON list that begins there, as it stands. */
function listAt(s: string, start: number): string | null {
  if (s[start] !== '[') return null;
  let [depth, inText] = [0, false];
  for (let i = start; i < Math.min(s.length, start + MOST_LIST); i++) {
    const c = s[i];
    if (inText) {
      if (c === '\\') i++;
      else if (c === '"') inText = false;
    } else if (c === '"') inText = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

const CONTENT = /"(?:contentUrl|embedUrl)"\s*:\s*"((?:[^"\\]|\\.){1,2048})"/g;
const inJson = (s: string): string => {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return '';
  }
};

/** The words first, those that a person wrote before those of a program; then the recordings, the player's own first. */
export function mediaOf(
  all: (selector: string) => Element[],
  at: (href: string | null | undefined) => string | undefined,
): PageMedia[] {
  const found: PageMedia[] = [];
  const add = (is: PageMedia['is'], href: string | null | undefined, language?: string | null): void => {
    const url = at(href);
    if (url?.startsWith('https:') === true) found.push({ is, url, ...languageOf(language) });
  };
  for (const t of all('track[src]'))
    if (/^(?:captions|subtitles|)$/i.test(t.getAttribute('kind') ?? ''))
      add('words', t.getAttribute('src'), t.getAttribute('srclang'));
  for (const s of all('script')) found.push(...tracksIn(s.textContent ?? ''));
  for (const el of all('audio[src],audio source[src],video[src],video source[src]'))
    add('sound', el.getAttribute('src'));
  for (const m of all(
    'meta[property="og:audio"],meta[property="og:audio:secure_url"],meta[property="og:audio:url"]',
  ))
    if (mediaByName(at(m.getAttribute('content')) ?? '') === 'sound') add('sound', m.getAttribute('content'));
  for (const s of all('script[type="application/ld+json"]'))
    for (const [, href = ''] of (s.textContent ?? '').slice(0, MOST_LIST).matchAll(CONTENT))
      if (mediaByName(at(inJson(href)) ?? '') === 'sound') add('sound', inJson(href));
  for (const a of all('a[href]')) {
    const is = mediaByName(at(a.getAttribute('href')) ?? '');
    if (is !== undefined) add(is, a.getAttribute('href'));
  }
  const rank = (m: PageMedia): number => (m.is === 'sound' ? 2 : m.byProgram === true ? 1 : 0);
  return [...new Map(found.toReversed().map((m) => [m.url, m])).values()]
    .toReversed()
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MOST_MEDIA);
}
