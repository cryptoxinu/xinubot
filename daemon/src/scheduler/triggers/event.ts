import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { FetchPage } from '../../tools/web/fetch-tool.ts';
import { openable } from '../../web/fetch/pipeline.ts';
import type { Trigger } from '../automation.ts';
import { feedItems } from './feed.ts';
import { prefixOf } from './kinds.ts';
import type { OwnPlaces } from './places.ts';
import type { Look, TriggerSource, Watch } from './port.ts';
import { type Item, atPointer, feedNames, fieldsOf, itemOf, nameIn, numberOf, passes } from './values.ts';

type EventTrigger = Extract<Trigger, { kind: 'event_source' }>;

const MINUTE = 60_000;
/** Watches of one page at one moment ask its site once. An older copy would hide what they are there to see. */
const READ_AGE_MS = MINUTE;
/** What is kept of a text, so that it can be said what has changed in it. The comparison is of all of it. */
const KEPT_CHARS = 60_000;
/** What one event says of a text. */
const SAID_CHARS = 4000;
const MOST_ITEMS = 5000;
const SAID_ITEMS = 20;
/** Recent identities, including entries from the first read and those that did not pass the filter. */
const KNOWN_ITEMS = 2000;
/** Only names learned later. Ordinary page turnover must not displace these. */
const LEARNED_NAMES = 2000;
/** Keep only digests, and only until the first look outside the cooldown. */
const PENDING_PAIRS = 1000;
type Pair = [id: string, url: string, paired: string];
type History = () => Pick<Store, 'readTx'>;

/** What was read at the place. */
interface Seen {
  text: string;
  items: Item[];
  /** Set when it is one value. */
  one?: Item;
  beside: Record<string, string>;
}
/** What stands in `watches.state`. */
interface Was {
  /** How often it has fired, so that the same value fires again when it comes back. */
  n: number;
  firedAt?: number;
  /** Something is there that has to wait for the end of the cooldown. */
  waits?: true;
  /** `changed` */
  digest?: string;
  text?: string;
  /** `crossed`: whether the filter held. */
  holds?: boolean;
  /** `new_items`: short digests, those that are there now first. */
  known?: string[];
  /** Names learned from later sightings, including those absent from the original firing. */
  aliases?: string[];
  /** A pending entry may have only one of its two names when the cooldown ends. */
  pending?: Pair[];
}

const unread = (what: string): XinuError => new XinuError('tool_failed', what, { reason: 'page_unread' });
const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field: `trigger.${field}` });
};

/** Looks at a page or a file, takes one place out of it and compares: a check without a script and without a model (rule 39). */
export function eventSource(p: {
  clock: Pick<Clock, 'now'>;
  store: History;
  fetchPage: () => FetchPage | null;
  places: OwnPlaces;
  /** Whether this Mac has any network now. Without one no page can be asked for, and none is at fault. */
  isOffline: () => boolean;
}): TriggerSource<EventTrigger> {
  async function read(w: Watch<EventTrigger>, signal: AbortSignal): Promise<Seen> {
    const { source, extract } = w.trigger;
    if (source.type === 'registered') throw new Error('that one looks itself');
    if (source.type === 'file') {
      const { text, name } = await p.places.read(w.space, source.path);
      return seenIn(extract, text, { title: name });
    }
    const fetch = p.fetchPage();
    if (fetch === null) throw new XinuError('unsupported', 'no page can be read now', { reason: 'web_off' });
    const how = { whole: true as const, ...(extract.type === 'css' ? { select: extract.selector } : {}) };
    const page = await fetch(w.space, source.url, { bot: w.bot, slug: w.slug }, signal, READ_AGE_MS, how);
    if (page.status !== 'ok') {
      if (p.isOffline()) throw new XinuError('tool_failed', 'there is no network', { reason: 'offline' });
      throw unread(page.status === 'error' ? page.error.message : `the page is not read (${page.reason})`);
    }
    return seenIn(extract, page.text, { title: page.title, url: page.finalUrl }, page.parts);
  }

  return {
    everyMinutes: ({ trigger: { source } }) => (source.type === 'registered' ? null : source.everyMinutes),
    check(_, { trigger: t, space }) {
      if (t.state === 'crossed' && (t.filter ?? []).length === 0)
        refuse(
          'say in `filter` which line is crossed, as {"field":"value","op":"below","value":100}',
          'filter',
        );
      if (t.extract.type === 'json_pointer' && t.extract.pointer !== '' && !t.extract.pointer.startsWith('/'))
        refuse('a pointer begins with /, as /offers/0/price', 'extract.pointer');
      if (t.source.type === 'web') openable(t.source.url);
      if (t.source.type !== 'file') return;
      if (t.extract.type === 'css') refuse('a file is read as text or as JSON', 'extract');
      p.places.real(space, t.source.path);
    },
    nextAt({ trigger }, state) {
      const { waits, firedAt } = state as unknown as Was;
      return waits === true && firedAt !== undefined ? firedAt + trigger.cooldown * MINUTE : null;
    },
    async poll(w, state, signal) {
      const seen = await read(w, signal);
      return compared(w, state as unknown as Was | null, seen, p.clock.now(), p.store);
    },
  };
}

function seenIn(
  extract: EventTrigger['extract'],
  text: string,
  beside: Seen['beside'],
  parts?: readonly string[],
): Seen {
  if (extract.type === 'feed') {
    const url = beside['url'];
    if (url === undefined) throw unread('a feed needs a web address');
    return { text: '', items: feedItems(text, url), beside };
  }
  if (extract.type === 'text') {
    const lines = text.split('\n').flatMap((l) => (l.trim() === '' ? [] : [l.trim()]));
    if (lines.length === 0) throw unread('it is empty');
    return { text: lines.join('\n'), items: lines.map((l) => ({ text: l })), beside };
  }
  if (extract.type === 'css') {
    // A page that was built anew has the place no more, and that is no change of what stood there.
    if (parts === undefined || parts.length === 0) throw unread('nothing on the page fits the selector');
    const items = parts.map((x) => ({ text: x }));
    const [one] = items;
    return { text: parts.join('\n'), items, ...(items.length === 1 && one ? { one } : {}), beside };
  }
  let whole: Json;
  try {
    whole = JSON.parse(text) as Json;
  } catch {
    throw unread('it is no JSON');
  }
  const found = atPointer(whole, extract.pointer);
  if (found === undefined) throw unread(`nothing stands at ${extract.pointer}`);
  const one = itemOf(found);
  return { text: one.text, items: Array.isArray(found) ? found.map(itemOf) : [one], one, beside };
}

const digestOf = (text: string): string => sha256Hex(text);
const shortOf = (name: string): string => digestOf(name).slice(0, 16);

/** Feed keys hold the identities counted in one firing, even those beyond the first twenty shown.
 * Only ask for matches on this page, within this member and address. Older keys lacked these identities. */
function firedBefore(store: History, w: Watch, prefix: string, names: string[]): Set<string> {
  const start = prefixOf(w.a.trigger, w.member) + prefix;
  return store().readTx((r) => {
    const rows = r
      .prepare(
        `SELECT DISTINCT entry.value AS name FROM occurrences o, json_each(substr(o.trigger_key, ?)) entry
         WHERE o.bot = ? AND o.automation = ? AND o.trigger_key GLOB ?
           AND entry.value IN (SELECT value FROM json_each(?))`,
      )
      .all([start.length + 1, w.bot, w.slug, `${start}*`, JSON.stringify(names)]);
    return new Set(rows.map((row) => String(row['name'])));
  });
}

interface Entries {
  known: string[];
  aliases?: string[];
  pending?: Pair[];
  fresh: Item[];
  key?: string;
}

function newItems(
  w: Watch<EventTrigger>,
  was: Was | null,
  items: Item[],
  inFilter: (item: Item) => boolean,
  store: History,
  cooling: boolean,
): Entries {
  const { source, extract } = w.trigger;
  if (extract.type === 'feed' && source.type === 'web')
    return newFeedItems(w, was, items, inFilter, store, cooling, `e:feed:${shortOf(source.url)}:`);
  const previous = new Set(was?.known);
  const recent = new Set<string>();
  const fresh: Item[] = [];
  const page = items.slice(0, MOST_ITEMS);
  for (const item of page) {
    const name = shortOf(nameIn(item));
    if (was !== null && !previous.has(name) && !recent.has(name) && inFilter(item)) fresh.push(item);
    recent.add(name);
  }
  const known = [...new Set([...recent, ...previous])].slice(0, Math.max(KNOWN_ITEMS, page.length));
  return { known, fresh };
}

/** A bare link can stand for just one GUID. Break ties by digest so reordering
 * the page cannot change which GUID is still new. */
function feedOwners(pairs: Pair[]): Map<string, string> {
  const owner = new Map<string, string>();
  for (const [id, url] of pairs) {
    const other = owner.get(url);
    if (other === undefined || id < other) owner.set(url, id);
  }
  return owner;
}

function newFeedItems(
  w: Watch,
  was: Was | null,
  items: Item[],
  inFilter: (item: Item) => boolean,
  store: History,
  cooling: boolean,
  prefix: string,
): Entries {
  const settled = new Set([...(was?.known ?? []), ...(was?.aliases ?? [])]);
  const prior = was?.pending ?? [];
  const byPair = new Map<string, Pair>();
  const page = items.map((item) => {
    const { name, link } = feedNames(item, shortOf);
    const save = [name];
    if (link && name !== link.url) {
      save.push(link.paired);
      byPair.set(name + link.url, [name, link.url, link.paired]);
    }
    return { item, name, link, save };
  });
  for (const pair of prior) byPair.set(pair[0] + pair[1], pair);
  const pairs = [...byPair.values()];

  // A match in history can teach another name even when the entry no longer passes the filter.
  const missing = new Set<string>();
  for (const { name, link, save } of page) {
    if (save.every((key) => settled.has(key))) continue;
    if (!settled.has(name)) missing.add(name);
    if (link && !settled.has(link.paired)) {
      missing.add(link.paired);
      if (!settled.has(link.url)) missing.add(link.url);
    }
  }
  if (was !== null && missing.size > 0) {
    for (const name of firedBefore(store, w, prefix, [...missing])) settled.add(name);
  }

  const learned = new Set<string>();
  const learn = (name: string): void => {
    if (!settled.has(name)) learned.add(name);
    settled.add(name);
  };
  // Known GUIDs account for their links before an unpaired URL can teach a GUID.
  // Prefer the association from cooldown when multiple IDs share a link.
  const owner = new Map([...feedOwners(pairs), ...feedOwners(prior)]);
  const learnLinks = (): void => {
    for (const [id, , paired] of pairs) if (settled.has(id)) learn(paired);
  };
  learnLinks();
  for (const [id, url, paired] of pairs) {
    if (settled.has(url) && !settled.has(paired) && owner.get(url) === id) learn(id);
  }
  learnLinks(); // An ID just learned can occur with another link on the same page.

  const recent = new Set<string>();
  const selected = new Set<string>();
  const fresh: Item[] = [];
  const counted: string[] = [];
  for (const { item, name, link, save } of page) {
    for (const key of save) recent.add(key);
    if (was === null || settled.has(name)) continue;
    if (link && name === link.url && settled.has(link.paired)) continue;
    const identity = owner.get(name) ?? name;
    if (selected.has(identity) || !inFilter(item)) continue;
    selected.add(identity);
    fresh.push(item);
    counted.push(...save);
  }

  // Only the selected copy goes in the occurrence key. Its other names belong to the watch.
  const pending: Pair[] = [];
  if (cooling) {
    const waiting = new Set([...selected, ...prior.map(([id]) => id)]);
    for (const pair of pairs) {
      const [id, url, paired] = pair;
      if (!waiting.has(id) || settled.has(id) || settled.has(paired)) continue;
      pending.push(pair);
      // Even a quiet poll with an incomplete copy must leave the entry eligible.
      recent.delete(id);
      recent.delete(url);
      recent.delete(paired);
    }
  } else {
    for (const name of counted) settled.add(name);
    for (const [id, url, paired] of pairs) {
      if (selected.has(id)) {
        learn(id);
        learn(paired);
      } else if (recent.has(id) || (recent.has(url) && owner.get(url) === id && !settled.has(paired))) {
        recent.add(id);
        recent.add(paired);
      }
    }
  }
  return {
    known: [...new Set([...recent, ...(was?.known ?? [])])].slice(0, KNOWN_ITEMS),
    aliases: [...new Set([...learned, ...(was?.aliases ?? [])])].slice(0, LEARNED_NAMES),
    pending: pending.slice(0, PENDING_PAIRS),
    fresh,
    key: prefix + JSON.stringify(counted),
  };
}

/** What is new since the last firing, or since the first look, which only remembers. */
function compared(w: Watch<EventTrigger>, was: Was | null, seen: Seen, now: number, store: History): Look {
  const { state: kind, filter = [], cooldown } = w.trigger;
  // A missing entry title or link must not match the title or address of the feed itself.
  const beside = w.trigger.extract.type === 'feed' ? {} : seen.beside;
  const inFilter = (item: Item): boolean => passes(filter, fieldsOf(item, beside));
  const isCrossed = (): boolean => {
    // A price that is not there says nothing of whether it is low.
    const asks = filter.filter((f) => f.op === 'above' || f.op === 'below');
    const isNumber = (item: Item): boolean =>
      asks.every((f) => numberOf(fieldsOf(item, seen.beside)(f.field) ?? '') !== null);
    if (asks.length > 0 && !seen.items.some(isNumber)) throw unread('no number stands there');
    return seen.items.some(inFilter) || inFilter(seen.one ?? { text: seen.text });
  };
  const firedAt = was?.firedAt;
  const cooling = firedAt !== undefined && now < firedAt + cooldown * MINUTE;
  const entries = kind === 'new_items' ? newItems(w, was, seen.items, inFilter, store, cooling) : null;
  const next = (n: number): Was => {
    if (kind === 'crossed') return { n, holds: isCrossed() };
    if (kind === 'changed') return { n, digest: digestOf(seen.text), text: cut(seen.text, KEPT_CHARS) };
    const aliases = entries?.aliases;
    return { n, known: entries?.known ?? [], ...(aliases === undefined ? {} : { aliases }) };
  };
  if (was === null) return { firings: [], state: next(0) as unknown as Json };

  const newest = next(was.n);
  const found: JsonObject | null =
    entries !== null
      ? listed(entries.fresh)
      : kind === 'crossed'
        ? newest.holds === true && was.holds !== true
          ? listed(seen.items.filter(inFilter), seen.text)
          : null
        : newest.digest !== was.digest && inFilter(seen.one ?? { text: seen.text })
          ? difference(was.text ?? '', newest.text ?? '')
          : null;
  if (cooling) {
    // Pending pairs describe possible duplicates without marking either name as delivered.
    const rest: Was = { ...was };
    if (entries?.aliases !== undefined) rest.aliases = entries.aliases;
    if (entries?.pending?.length) rest.pending = entries.pending;
    else delete rest.pending;
    if (found === null) {
      delete rest.waits;
      if (w.trigger.extract.type === 'feed' && entries !== null) rest.known = entries.known;
    } else rest.waits = true;
    return { firings: [], state: rest as unknown as Json };
  }
  const kept = firedAt === undefined ? {} : { firedAt };
  if (found === null) return { firings: [], state: { ...newest, ...kept } };
  const n = was.n + 1;
  return {
    firings: [
      {
        key: entries?.key ?? `e:${shortOf(canonicalJson(found))}:${n}`,
        event: { ...placeOf(w.trigger), ...seen.beside, state: kind, ...found },
        labels: NONE,
      },
    ],
    state: { ...newest, n, firedAt: now },
  };
}
const placeOf = ({ source }: EventTrigger): JsonObject =>
  source.type === 'web'
    ? { address: source.url }
    : source.type === 'file'
      ? { file: source.path.relPath }
      : {};

const cut = (s: string, limit = SAID_CHARS): string => s.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
function listed(items: readonly Item[], value?: string): JsonObject | null {
  if (items.length === 0 && value === undefined) return null;
  const said = items
    .slice(0, SAID_ITEMS)
    .map((x) => (x.text.length <= SAID_CHARS ? (x.json ?? x.text) : cut(x.text)));
  return { items: said, count: items.length, ...(items.length === 0 ? { now: cut(value ?? '') } : {}) };
}
/** The lines that are new and those that are gone; where only their order has changed, how it is now. */
function difference(before: string, now: string): JsonObject {
  const [old, own] = [before.split('\n'), now.split('\n')];
  const [had, has] = [new Set(old), new Set(own)];
  const [added, gone] = [own.filter((l) => !had.has(l)), old.filter((l) => !has.has(l))];
  const isOrder = added.length === 0 && gone.length === 0;
  return { now: cut((isOrder ? own : added).join('\n')), before: cut((isOrder ? old : gone).join('\n')) };
}
