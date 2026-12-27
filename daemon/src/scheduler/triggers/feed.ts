import type { Json, JsonObject } from '@xinu/proto';
import { sax } from '../../documents/sax.ts';
import { XinuError } from '../../errors.ts';
import { visible } from '../../web/fetch/visible.ts';
import { type Item, itemOf } from './values.ts';

const MOST_CHARS = 512_000;
const MOST_ENTRIES = 500;
const MOST_ELEMENTS = 20_000;
const MOST_DEPTH = 32;
const MOST_ID = 1024;
const MOST_URL = 2048;
const JSON_VERSIONS = ['https://jsonfeed.org/version/1', 'https://jsonfeed.org/version/1.1'];

const unread = (): XinuError =>
  new XinuError('tool_failed', 'the feed could not be read in full', { reason: 'page_unread' });

/** Only the text of the one page already read. Never follow links, enclosures or a next page. */
export function feedItems(text: string, base: string): Item[] {
  if (text.length > MOST_CHARS) throw unread();
  const body = text.trim();
  try {
    return body.startsWith('{') ? jsonItems(body, base) : xmlItems(body, base);
  } catch {
    // A parser error can contain words of the site. No partial list may move the watch.
    throw unread();
  }
}

interface Entry {
  id?: string;
  title?: string;
  url?: string;
  publishedAt?: string;
}

/** Keep the whole identifier for nameIn. Neither a rewritten title nor a changed date makes another entry. */
function item(entry: Entry, base: string): Item {
  const id = visible(entry.id ?? '').trim();
  const link = visible(entry.url ?? '').trim();
  const url = link && link.length <= MOST_URL ? URL.parse(link, base) : null;
  const fields: JsonObject = {};
  if (id.length > MOST_ID) throw unread();
  if (id) fields['id'] = id;
  if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
    url.hash = '';
    if (url.href.length <= MOST_URL) fields['url'] = url.href;
  }
  if (!id && !fields['url']) throw unread();
  const title = visible(entry.title ?? '').trim().replaceAll(/\s+/g, ' ');
  const date = visible(entry.publishedAt ?? '').trim();
  if (title) fields['title'] = title.slice(0, 400).toWellFormed();
  if (date) fields['publishedAt'] = date.slice(0, 100).toWellFormed();
  return itemOf(fields);
}

const object = (v: Json): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const string = (v: Json | undefined): string => (typeof v === 'string' ? v : '');

/** Only look at these fields. Nested content and extensions are neither walked nor saved. */
function jsonItems(body: string, base: string): Item[] {
  const feed = JSON.parse(body) as Json;
  if (!object(feed) || !JSON_VERSIONS.includes(string(feed['version']))) throw unread();
  const items = feed['items'];
  if (!Array.isArray(items) || items.length > MOST_ENTRIES) throw unread();
  return items.map((entry) => {
    if (!object(entry)) throw unread();
    return item(
      {
        id: string(entry['id']),
        title: string(entry['title']),
        url: string(entry['url']),
        publishedAt: string(entry['date_published']),
      },
      base,
    );
  });
}

/** RSS channel items and Atom entries. Read direct children only, leaving extension elements alone. */
function xmlItems(body: string, base: string): Item[] {
  const parser = sax.parser(true, { strictEntities: true, maxTagDepth: MOST_DEPTH });
  const items: Item[] = [];
  let depth = 0;
  let elements = 0;
  let atom = false;
  let prefix = '';
  let channel = false;
  let entry: Entry | undefined;
  let field: keyof Entry | undefined;
  let value = '';
  parser.ondoctype = () => {
    throw unread();
  };
  parser.onerror = (error) => {
    throw error;
  };
  parser.onopentag = ({ name, attributes }) => {
    depth++;
    elements++;
    if (elements > MOST_ELEMENTS || depth > MOST_DEPTH) throw unread();
    if (depth === 1) {
      if (elements !== 1) throw unread();
      prefix = name.slice(0, name.indexOf(':') + 1);
      atom = name === prefix + 'feed';
      if (!atom && name !== 'rss') throw unread();
      return;
    }
    if (!atom && depth === 2) {
      if (name !== 'channel' || channel) throw unread();
      channel = true;
      return;
    }
    const level = atom ? 2 : 3;
    if (depth === level && name === (atom ? prefix + 'entry' : 'item')) {
      if (items.length >= MOST_ENTRIES) throw unread();
      entry = {};
    }
    if (!entry || depth !== level + 1) return;
    if (name === (atom ? prefix + 'id' : 'guid')) field = 'id';
    else if (name === prefix + 'title') field = 'title';
    else if (name === (atom ? prefix + 'published' : 'pubDate')) field = 'publishedAt';
    else if (!atom && name === 'link') field = 'url';
    else if (atom && name === prefix + 'link' && (attributes['rel'] ?? 'alternate') === 'alternate')
      entry.url ??= attributes['href'] ?? '';
  };
  parser.ontext = parser.oncdata = (part) => {
    if (field) value += part;
  };
  parser.onclosetag = () => {
    const level = atom ? 2 : 3;
    if (entry && depth === level + 1 && field) {
      entry[field] ??= value;
      field = undefined;
      value = '';
    }
    if (entry && depth === level) {
      items.push(item(entry, base));
      entry = undefined;
    }
    depth--;
  };
  parser.write(body).close();
  if (depth !== 0 || (!atom && !channel)) throw unread();
  return items;
}
