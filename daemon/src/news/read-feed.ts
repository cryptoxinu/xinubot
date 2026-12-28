import type { Json, JsonObject } from '@xinu/proto';
import { sax } from '../documents/sax.ts';
import { XinuError } from '../errors.ts';
import { linkBase } from '../scheduler/triggers/feed.ts';
import { type PageMedia, mediaByName } from '../web/fetch/media.ts';
import { visible } from '../web/fetch/visible.ts';

/** So many entries of one feed are read. Some have all that they ever told in them, and the newest at the end. */
const MOST_ENTRIES = 5000;
const MOST_ELEMENTS = 300_000;
const MOST_DEPTH = 256;
const MOST_FAULTS = 1000;
const MOST_FIELD = 20_000;
const MOST_MEDIA = 12;
const MOST_URL = 2048;
const TITLE = 300;
const SUMMARY = 600;

export interface FeedEntry {
  /** The name that the feed gives it. */
  id?: string;
  title: string;
  url?: string;
  /** Missing when the feed gives none that can be read. */
  at?: number;
  summary: string;
  /** The transcripts and the recording of an episode, the transcripts first. */
  media?: PageMedia[];
}
export interface ReadFeed {
  title: string;
  entries: FeedEntry[];
}
interface Raw {
  id: string;
  title: string;
  url: string;
  date: string;
  summary: string;
  base: string | undefined;
  /** The `guid` of RSS is an address, unless it says that it is none. */
  isLink: boolean;
  media: PageMedia[];
}
type Field = 'id' | 'title' | 'url' | 'date' | 'summary';

/**
 * The entries of an RSS, Atom or JSON Feed, as far as they can be read. Feeds in the wild are broken in many ways, and a
 * follower who gives up at the first fault tells nobody anything: what is broken is left out, and the rest counts. It
 * throws only for what is no feed. Whoever has to know that nothing is missing reads with `feedItems`.
 */
export function readFeed(text: string, base: string): ReadFeed {
  const body = text.trim();
  const found = body.startsWith('{') ? fromJson(body, base) : fromXml(body, base);
  if (found === null) throw new XinuError('tool_failed', 'this is no feed', { reason: 'no_feed' });
  return found;
}

const NAMED: Readonly<Record<string, string>> = {
  ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—' },
  ...{ lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', shy: '' },
};
const signOf = (whole: string, name: string): string => {
  if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? whole;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 31 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : ' ';
};
/** Marks inside a line, which part no word from the sign behind it. */
const INLINE = /<\/?(?:a|abbr|b|cite|code|em|i|mark|q|s|small|span|strong|sub|sup|u|wbr)(?:\s[^<>]*)?>/gi;
/** The words alone. Titles and summaries are often HTML, packed once or twice. */
export const wordsOf = (html: string, most: number): string =>
  visible(
    html
      .slice(0, MOST_FIELD)
      .replaceAll(/&(#x?[\da-f]{1,6}|[a-z]{2,8});/gi, signOf)
      .replaceAll(/<(?:script|style)\b[^<>]*>[^<]*/gi, ' ')
      .replaceAll(INLINE, '')
      .replaceAll(/<\/?[a-z!][^<>]*>/gi, ' ')
      .replaceAll(/&(#x?[\da-f]{1,6}|[a-z]{2,8});/gi, signOf),
  )
    .replaceAll(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, most)
    .toWellFormed();

const EARLIEST = Date.UTC(1995, 0);
/** Undefined for what is no date. Whoever writes the name of a zone that nobody knows is a few hours off at most. */
export function timeOf(text: string): number | undefined {
  const s = visible(text).trim().slice(0, 100);
  for (const one of [s, s.replace(/\s+[A-Z]{2,5}$/, ' GMT'), s.replace(/^\p{L}+\.?,\s*/u, '')]) {
    const at = /\d{4}|\d \p{L}{3} \d\d/u.test(one) ? Date.parse(one) : NaN;
    if (at >= EARLIEST) return at;
  }
  return undefined;
}

function addressOf(given: string, base: string | undefined): string | undefined {
  const link = visible(given).trim();
  const u = link === '' || link.length > MOST_URL ? null : URL.parse(link, base);
  if (u === null || !['https:', 'http:'].includes(u.protocol) || u.username !== '' || u.password !== '')
    return undefined;
  u.hash = '';
  return u.href.length <= MOST_URL ? u.href : undefined;
}

/** `type` is what the feed calls it. An attachment that is neither is left out. */
function mediaIn(raw: Raw, href: unknown, type: unknown, isWords = false): void {
  const url = typeof href === 'string' ? addressOf(href, raw.base) : undefined;
  if (url === undefined || raw.media.length >= MOST_MEDIA) return;
  const isSound =
    (typeof type === 'string' && /^(?:audio|video)\//i.test(type)) || mediaByName(url) === 'sound';
  if (isWords) raw.media.push({ is: 'words', url });
  else if (isSound) raw.media.push({ is: 'sound', url });
}
const wordsFirst = (media: readonly PageMedia[]): PageMedia[] =>
  media.toSorted((a, b) => Number(a.is === 'sound') - Number(b.is === 'sound'));

/** Null: nothing in it can be told or known again. */
function entryOf(raw: Raw): FeedEntry | null {
  const id = visible(raw.id).trim();
  const own = raw.isLink && /^https?:\/\//i.test(id) ? id : '';
  const url = addressOf(raw.url || own, raw.base);
  const summary = wordsOf(raw.summary, SUMMARY);
  const title = wordsOf(raw.title, TITLE) || summary.slice(0, 120);
  if (title === '') return null;
  const at = timeOf(raw.date);
  return {
    ...{ title, summary },
    ...(id === '' ? {} : { id }),
    ...(url === undefined ? {} : { url }),
    ...(at === undefined ? {} : { at }),
    ...(raw.media.length === 0 ? {} : { media: wordsFirst(raw.media) }),
  };
}

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const string = (v: Json | undefined): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

function fromJson(body: string, base: string): ReadFeed | null {
  let feed: Json;
  try {
    feed = JSON.parse(body) as Json;
  } catch {
    return null;
  }
  if (!isObject(feed) || !/^https?:\/\/(?:www\.)?jsonfeed\.org\/version\//.test(string(feed['version'])))
    return null;
  const { items } = feed;
  const entries = (Array.isArray(items) ? items.slice(0, MOST_ENTRIES) : []).flatMap((x) => {
    if (!isObject(x)) return [];
    const raw: Raw = {
      ...{ id: string(x['id']), title: string(x['title']), base, isLink: true, media: [] },
      url: string(x['url']) || string(x['external_url']),
      date: string(x['date_published']) || string(x['date_modified']),
      summary: string(x['summary']) || string(x['content_text']) || string(x['content_html']),
    };
    const { attachments } = x;
    for (const a of Array.isArray(attachments) ? attachments : [])
      if (isObject(a)) mediaIn(raw, a['url'], a['mime_type']);
    return entryOf(raw) ?? [];
  });
  return { title: wordsOf(string(feed['title']), TITLE), entries };
}

/** What stands in an entry, by its name without a prefix. The first that is there counts, in this order. */
const RSS: Readonly<Record<string, Field>> = {
  ...{ guid: 'id', title: 'title', link: 'url', pubDate: 'date', 'dc:date': 'date' },
  ...{ description: 'summary', 'content:encoded': 'summary' },
};
const ATOM: Readonly<Record<string, Field>> = {
  ...{ id: 'id', title: 'title', published: 'date', issued: 'date', updated: 'date' },
  ...{ summary: 'summary', content: 'summary' },
};
class Enough extends Error {}

function fromXml(body: string, base: string): ReadFeed | null {
  // A name that nobody has told the meaning of stays as it stands, and nothing of a DOCTYPE is carried out.
  const parser = sax.parser(true, { strictEntities: false });
  const entries: FeedEntry[] = [];
  let kind = null as 'rss' | 'rdf' | 'atom' | null;
  let prefix = '';
  let [title, elements, depth, faults] = ['', 0, 0, 0];
  let entry = null as Raw | null;
  /** What is read now: a field of the entry, or the title of the feed. */
  let into = null as { field: Field | 'feed'; depth: number; text: string; from: string } | null;
  /** `published` counts before `updated`, and a summary before the whole text, wherever they stand. */
  const taken = new Map<Field, number>();

  const localOf = (name: string): string =>
    name.startsWith(prefix) ? name.slice(prefix.length) : `-${name}`;
  const levelOf = (): number => (kind === 'rss' ? 3 : 2);
  parser.onerror = () => {
    if (++faults > MOST_FAULTS) throw new Enough();
    // It goes on behind the fault.
    parser.error = null;
  };
  parser.onopentag = ({ name, attributes }) => {
    depth++;
    if (++elements > MOST_ELEMENTS || depth > MOST_DEPTH) throw new Enough();
    if (kind === null) {
      const local = name.slice(name.indexOf(':') + 1).toLowerCase();
      kind = local === 'rss' ? 'rss' : local === 'rdf' ? 'rdf' : local === 'feed' ? 'atom' : null;
      if (kind === null) throw new Enough();
      if (kind === 'atom') prefix = name.slice(0, name.indexOf(':') + 1);
      return;
    }
    if (into !== null) return;
    const level = levelOf();
    const local = localOf(name);
    if (depth === level && local === (kind === 'atom' ? 'entry' : 'item')) {
      if (entries.length >= MOST_ENTRIES) throw new Enough();
      entry = {
        id: '',
        title: '',
        url: '',
        date: '',
        summary: '',
        base: linkBase(parser.tags, base),
        isLink: true,
        media: [],
      };
      taken.clear();
      return;
    }
    const isOfFeed = entry === null && depth === (kind === 'atom' ? 2 : 3) && local === 'title';
    if (isOfFeed && title === '') into = { field: 'feed', depth, text: '', from: local };
    if (entry === null || depth !== level + 1) return;
    if (local === 'enclosure') return mediaIn(entry, attributes['url'], attributes['type']);
    if (local === 'podcast:transcript') return mediaIn(entry, attributes['url'], attributes['type'], true);
    if (kind === 'atom' && local === 'link' && attributes['rel'] === 'enclosure')
      return mediaIn(entry, attributes['href'], attributes['type']);
    if (kind === 'atom' && local === 'link') {
      const isPage = (attributes['rel'] ?? 'alternate') === 'alternate';
      if (!isPage || entry.url !== '') return;
      entry.url = attributes['href'] ?? '';
      entry.base = linkBase(parser.tags, base);
      return;
    }
    const field = (kind === 'atom' ? ATOM : RSS)[local];
    if (field === undefined) return;
    if (local === 'guid') entry.isLink = attributes['isPermaLink'] !== 'false';
    into = { field, depth, text: '', from: local };
  };
  parser.ontext = parser.oncdata = (part) => {
    if (into !== null && into.text.length < MOST_FIELD) into.text += part;
  };
  parser.onclosetag = () => {
    if (into?.depth === depth) {
      const { field, text, from } = into;
      into = null;
      if (field === 'feed') title = wordsOf(text, TITLE);
      else if (entry !== null && text.trim() !== '') {
        const rank = Object.keys(kind === 'atom' ? ATOM : RSS).indexOf(from);
        if (rank < (taken.get(field) ?? Infinity)) {
          entry[field] = text.trim();
          taken.set(field, rank);
        }
      }
    } else if (entry !== null && depth === levelOf()) {
      const read = entryOf(entry);
      if (read !== null) entries.push(read);
      entry = null;
    }
    depth--;
  };
  try {
    parser.write(body).close();
  } catch (e) {
    if (!(e instanceof Enough)) throw e;
  }
  return kind === null ? null : { title, entries };
}
