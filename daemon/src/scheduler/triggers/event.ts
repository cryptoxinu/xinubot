import type { Json, JsonObject } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { NONE } from '../../tools/labels.ts';
import type { FetchPage } from '../../tools/web/fetch-tool.ts';
import { openable } from '../../web/fetch/pipeline.ts';
import type { Trigger } from '../automation.ts';
import { feedItems } from './feed.ts';
import type { OwnPlaces } from './places.ts';
import type { Look, TriggerSource, Watch } from './port.ts';
import { type Item, atPointer, fieldsOf, itemOf, nameIn, numberOf, passes } from './values.ts';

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
/** So many of the entries that are gone are known again when they come back. */
const KNOWN_ITEMS = 2000;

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
}

const unread = (what: string): XinuError => new XinuError('tool_failed', what, { reason: 'page_unread' });
const refuse = (what: string, field: string): never => {
  throw new XinuError('invalid_argument', what, { field: `trigger.${field}` });
};

/** Looks at a page or a file, takes one place out of it and compares: a check without a script and without a model (rule 39). */
export function eventSource(p: {
  clock: Pick<Clock, 'now'>;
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
    const page = await fetch(w.space, source.url, 'owner', signal, READ_AGE_MS, how);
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
      return compared(w, state as unknown as Was | null, seen, p.clock.now());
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
const shortOf = (item: Item): string => digestOf(nameIn(item)).slice(0, 16);

/** What is new since the last firing, or since the first look, which only remembers. */
function compared(w: Watch<EventTrigger>, was: Was | null, seen: Seen, now: number): Look {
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
  const items = seen.items.slice(0, MOST_ITEMS);
  const names = kind === 'new_items' ? items.map(shortOf) : [];
  const next = (n: number): Was => {
    if (kind === 'crossed') return { n, holds: isCrossed() };
    if (kind === 'changed') return { n, digest: digestOf(seen.text), text: seen.text.slice(0, KEPT_CHARS) };
    const known = [...new Set([...names, ...(was?.known ?? [])])];
    return { n, known: known.slice(0, Math.max(KNOWN_ITEMS, names.length)) };
  };
  if (was === null) return { firings: [], state: next(0) as unknown as Json };

  const known = new Set(was.known);
  const fresh = items.filter((_, i) => !known.has(names[i] ?? '') && names.indexOf(names[i] ?? '') === i);
  const newest = next(was.n);
  const found: JsonObject | null =
    kind === 'new_items'
      ? listed(fresh.filter(inFilter))
      : kind === 'crossed'
        ? newest.holds === true && was.holds !== true
          ? listed(seen.items.filter(inFilter), seen.text)
          : null
        : newest.digest !== was.digest && inFilter(seen.one ?? { text: seen.text })
          ? difference(was.text ?? '', seen.text.slice(0, KEPT_CHARS))
          : null;
  const { firedAt } = was;
  if (firedAt !== undefined && now < firedAt + cooldown * MINUTE) {
    // Nothing moves until its end, and then the newest is held against what was told last.
    const rest: Was = { ...was };
    if (found === null) delete rest.waits;
    else rest.waits = true;
    return { firings: [], state: rest as unknown as Json };
  }
  const kept = firedAt === undefined ? {} : { firedAt };
  if (found === null) return { firings: [], state: { ...newest, ...kept } };
  const n = was.n + 1;
  return {
    firings: [
      {
        key: `e:${digestOf(canonicalJson(found)).slice(0, 16)}:${n}`,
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

const cut = (s: string): string => s.slice(0, SAID_CHARS);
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
