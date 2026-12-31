import type { Json, MessageBlock } from '@xinu/proto';
import { type Reader, atReset } from '../engine/rows.ts';
import { THEIR_MESSAGE } from '../memory/pass/own-messages.ts';
import { addressIn, ownParts, ownWords } from '../policy/named-sites.ts';
import type { AddressFacts } from '../policy/types.ts';
import { plainWords } from '../browser/write-words.ts';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { OWNER_PLACE } from '../tools/labels.ts';
import { namesStreet } from './streets.ts';
import { type StoredCall, type StoredResult, readBlob, readJson } from '../tools/stored.ts';

/** An address that a source gave, and where it stood. */
export interface Link {
  url: string;
  /** `owner`, `search`, the origin of a page, or a stable id as `mail:<id>`. Without white space. */
  from: string;
  /** Address from the mail header, separate from the message id and its display name. */
  sender?: string;
}
/** A tool step as it was stored. */
export interface ReadStep {
  tool: string;
  operation: string;
  args: Json;
  result: StoredResult;
  /** The whole of a long result was purged, so this has its two ends alone. */
  isCut?: boolean;
}
export type LinksOf = (s: ReadStep) => Link[];

/** Where the messages in a result want their answers, when that is not who wrote them. */
export type AnswersOf = (s: ReadStep) => string[];
/** The streets in what a tool has found, each as it stands there. */
export type StreetsOf = (s: ReadStep) => string[];
interface ReaderOfLinks {
  linksOf: LinksOf;
  answersOf?: AnswersOf | undefined;
  streetsOf?: StreetsOf | undefined;
  opens: boolean;
}

const readers = new Registry<string, ReaderOfLinks>('reader of links');
/**
 * In `wire`: how the addresses in the results of a tool are found again. Code that read the source says where they
 * stood, never the page or the model. A tool of which nobody says so gives none: what a shell prints or a file of the
 * bot holds can be text that the model wrote itself. With `opens: false` its addresses may stand in a document, and no
 * page is opened for them. `tool` may end in `*`, for tools that are looked up when they are asked for.
 */
export const registerLinks = (
  tool: string,
  linksOf: LinksOf,
  { opens = true, ...more }: { opens?: boolean; answersOf?: AnswersOf; streetsOf?: StreetsOf } = {},
): void => readers.add(tool, { linksOf, ...more, opens });
const readerOf = (tool: string): ReaderOfLinks | undefined =>
  readers.get(tool) ??
  readers
    .keys()
    .flatMap((k) => (k.endsWith('*') && tool.startsWith(k.slice(0, -1)) ? (readers.get(k) ?? []) : []))[0];

export interface AddressRecord {
  /** What the policy must know of an address in this thread (rules 25 to 27). */
  facts(threadId: string, url: string): Promise<AddressFacts>;
  /** A form offered by a mail. Its link gives no permission to open a page. */
  formMail(threadId: string, url: string): Promise<Link | undefined>;
  /**
   * Who named this address in this thread, as `Link.from` says it: the owner before everybody else, and then the first that
   * was read with it, or with a page below or above it. Null: nothing here holds it.
   */
  sourceOf(threadId: string, url: string): Promise<string | null>;
  /** The names on X, in small letters, that the owner wrote or a source linked to in this thread. */
  handles(threadId: string): Promise<ReadonlySet<string>>;
  /** Every address, as it stood, that the owner wrote or a tool has read in this thread. */
  addresses(threadId: string): Promise<ReadonlySet<string>>;
  /**
   * Where the messages want their answers that a tool has read in this thread or in any other of the same task, when that
   * is not who wrote them. It throws while not all of those results can be looked through: nobody is told then that there is
   * none. Only what was purged on purpose counts as nothing.
   */
  answers(threadId: string): Promise<ReadonlySet<string>>;
  /** Whether these words stood, one after the other, in something public that a tool has read in this thread. */
  holds(threadId: string, words: string): Promise<boolean>;
  /**
   * Whether these words name a street that a tool found around the owner in this thread, and that they did not write
   * themselves. Also true while that cannot be looked through.
   */
  tellsPlace(threadId: string, words: string): Promise<boolean>;
}

const MAX_URL = 2048;
const MAX_STEPS = 2000;
const MAX_MESSAGES = 1000;
const MAX_FILE = 1_000_000;
/** Of so many steps the links are kept in memory. What a step holds never changes. */
const KEPT_STEPS = 5000;
const MAX_LEVELS = 8;
/** So many of the last results are looked through for a text. */
const MOST_SEARCHED = 60;

/** One spelling for one address: without the fragment, which no site hears of, and as `https`, as it is asked for. */
export function plainAddress(url: string): URL | null {
  const u = URL.parse(url);
  if (u === null || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  if (u.protocol === 'http:') u.protocol = 'https:';
  u.hash = '';
  return u;
}

/** Signs that end a sentence and no address. */
const ENDS = new Set('.,;:!?*_…');
/** By hand, from the back: a pattern would begin anew at each of a million dots. */
function withoutEnd(s: string): string {
  let end = s.length;
  while (end > 0 && ENDS.has(s[end - 1] ?? '')) end -= 1;
  return s.slice(0, end);
}
/** Every address that stands in a text, as it stands there. Its time grows with the text and no faster. */
export function addressesIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`{}|\\^]+/gi) ?? [];
  return found.flatMap((x) => {
    // `](address)`: what follows the bracket is no part of it.
    const bracket = x.slice(0, MAX_URL + 1).search(/[)\]]/);
    const whole = x.length > MAX_URL ? [] : [withoutEnd(x)];
    return [...new Set([...whole, ...(bracket < 0 ? [] : [x.slice(0, bracket)])])];
  });
}
/** Places of X that are nobody's name. */
const NO_HANDLE = new Set('i home search explore intent share hashtag settings messages login'.split(' '));
/** Whose page or post of X this is, in small letters. */
function handleIn(url: string): string | null {
  const u = URL.parse(url);
  if (u === null || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.hostname)) return null;
  const name = (u.pathname.split('/', 2)[1] ?? '').toLowerCase();
  return /^\w{1,15}$/.test(name) && !NO_HANDLE.has(name) ? name : null;
}

/** The address with its part behind the site as one text, in which a model can write. */
const tail = (u: URL): string => u.pathname + u.search;
/** The characters of `now` that `given` does not have in the same place, from both ends. */
export function differing(given: string, now: string): number {
  if (given === now) return 0;
  let start = 0;
  while (start < Math.min(given.length, now.length) && given[start] === now[start]) start += 1;
  let end = 0;
  const most = Math.min(given.length, now.length) - start;
  while (end < most && given.at(-1 - end) === now.at(-1 - end)) end += 1;
  // To leave something out tells something too.
  return Math.max(1, now.length - start - end);
}

/** Whether the owner wrote this very address in this thread or in the one that gave it its task. */
export function isGivenByOwner(r: Reader, threadId: string, url: string): boolean {
  const asked = plainAddress(url)?.href;
  return asked !== undefined && ownAddresses(r, threadId).some((u) => u.href === asked);
}
/**
 * Whether the owner wrote this name of a host in this thread or in the one that gave it its task: "open fritz.box", "my nas".
 * It says that the name is theirs, so that asking for it tells nobody anything, and not that they ordered something.
 */
export function isNamedByOwner(r: Reader, threadId: string, host: string): boolean {
  const names = (text: string): boolean =>
    (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) ?? []).some(
      (word) => word.replace(/[.-]+$/, '') === host,
    );
  return threadsAbove(r, threadId).some((id) =>
    messagesIn(r, id).some((m) => m.own && m.blocks.flatMap(ownParts).some(names)),
  );
}
function ownAddresses(r: Reader, threadId: string): URL[] {
  return ownAddressesIn(
    threadsAbove(r, threadId).flatMap((id) => messagesIn(r, id).flatMap((m) => (m.own ? m.blocks : []))),
  );
}
/** The addresses that the owner typed or said themselves in these. */
export function ownAddressesIn(blocks: readonly MessageBlock[]): URL[] {
  const own = blocks.flatMap((b) => [
    ...ownWords(b).flatMap((w) => [addressIn(w) ?? [], addressesIn(w)].flat()),
    ...ownParts(b).flatMap(addressesIn),
  ]);
  return own.flatMap((u) => plainAddress(u) ?? []);
}

const partsOf = (u: URL): string[] =>
  u.pathname
    .replace(/\.git\/?$/, '')
    .split('/')
    .filter((p) => p !== '');
const rankOf = (from: string): number => (from === 'owner' ? 0 : from === 'search' ? 1 : 2);

export class StoredAddresses implements AddressRecord {
  readonly #store: () => Store;
  readonly #blobs: () => BlobStore;
  readonly #kept = new Map<string, Link[]>();
  readonly #answers = new Map<string, string[]>();

  constructor(o: { store: () => Store; blobs: () => BlobStore }) {
    this.#store = o.store;
    this.#blobs = o.blobs;
  }

  async facts(threadId: string, url: string): Promise<AddressFacts> {
    const asked = plainAddress(url);
    const unknown: AddressFacts = {
      ...{ url, unchanged: false, siteGiven: false, composedLength: url.length, ownerNamed: false },
      masked: false,
    };
    if (asked === null) return unknown;
    const given = (await this.#given(threadId)).flatMap((l) => {
      const at = plainAddress(l.url);
      return at?.origin === asked.origin
        ? [{ from: l.from, composed: differing(tail(at), tail(asked)) }]
        : [];
    });
    // `sort` keeps the order of those that are equal, so the first source stands before a later one.
    const [nearest] = given.sort((a, b) => a.composed - b.composed || rankOf(a.from) - rankOf(b.from));
    if (nearest === undefined) return { ...unknown, composedLength: asked.host.length + tail(asked).length };
    return {
      ...{ url, unchanged: nearest.composed === 0, siteGiven: true, composedLength: nearest.composed },
      ...{ ownerNamed: given.some((g) => g.from === 'owner'), learnedFrom: nearest.from, masked: false },
    };
  }

  async formMail(threadId: string, url: string): Promise<Link | undefined> {
    // A fragment can carry text to a form, even though it is not sent in an HTTP request.
    const asked = URL.parse(url);
    if (asked?.protocol !== 'https:') return undefined;
    const links = await this.#given(threadId, { all: true });
    return links.find((l) => l.from.startsWith('mail:') && URL.parse(l.url)?.href === asked.href);
  }

  async sourceOf(threadId: string, url: string): Promise<string | null> {
    const asked = plainAddress(url);
    if (asked === null) return null;
    const all = await this.#given(threadId, { all: true });
    const near = all.flatMap(({ url: other, from }) => {
      const at = plainAddress(other);
      if (at === null || at.origin !== asked.origin) return [];
      const [a, b] = [partsOf(at), partsOf(asked)];
      const isWithin = Math.min(a.length, b.length) >= 2 && a.every((p, i) => i >= b.length || p === b[i]);
      return isWithin ? [{ from, isExact: a.length === b.length }] : [];
    });
    const rank = (x: { from: string; isExact: boolean }): number => (x.isExact ? 0 : 3) + rankOf(x.from);
    // `sort` keeps the order of those that are equal, so the first source stands before a later one.
    return near.sort((a, b) => rank(a) - rank(b))[0]?.from ?? null;
  }

  async handles(threadId: string): Promise<ReadonlySet<string>> {
    const messages = this.#store().readTx((r) =>
      threadsAbove(r, threadId).flatMap((id) => messagesIn(r, id)),
    );
    const words = messages.filter((m) => m.own).flatMap((m) => m.blocks.flatMap(ownWords));
    const typed = words.flatMap((w) => /^@?(\w{1,15})[.!?:…]{0,3}$/u.exec(w)?.[1]?.toLowerCase() ?? []);
    const linked = (await this.#given(threadId)).flatMap((l) => handleIn(l.url) ?? []);
    return new Set([...typed, ...linked]);
  }

  async addresses(threadId: string): Promise<ReadonlySet<string>> {
    return new Set((await this.#given(threadId, { all: true })).map((l) => l.url));
  }

  async answers(threadId: string): Promise<ReadonlySet<string>> {
    const tools = readers.keys().filter((k) => readers.get(k)?.answersOf !== undefined);
    const steps = this.#store().readTx((r) => stepsOfTask(r, threadId, tools, MAX_STEPS + 1));
    if (steps.length > MAX_STEPS)
      throw new XinuError(
        'tool_failed',
        'too much was read in this chat to look through all of it, and it says where answers may go. Do this in a new chat',
      );
    const all: string[] = [];
    for (const s of steps) all.push(...(await this.#answersIn(s)));
    return new Set(all);
  }
  async #answersIn(s: StoredStep): Promise<string[]> {
    const key = `${s.id} ${s.blob}`;
    const there = this.#answers.get(key);
    if (there !== undefined) return there;
    try {
      // What was purged is gone for the model too, and nobody can answer to it any more.
      if (this.#isPurged(s.blob)) return [];
      const said = await this.#stepOf(s);
      const full = said?.result.full;
      // The step itself has the two ends of what was purged, and the model reads them still.
      const isCut = full !== undefined && this.#isPurged(full);
      const read = said === null ? null : isCut ? { ...said, isCut } : await this.#whole(said);
      const found = read === null ? [] : (readerOf(s.tool)?.answersOf?.(read) ?? []);
      keep(this.#answers, key, found);
      return found;
    } catch (e) {
      const what =
        'what was read here before cannot be read now, and it says where answers may go. Try again';
      throw Object.assign(new XinuError('tool_failed', what), { cause: e });
    }
  }
  /** Only a purge takes the row of a file that something still names. One that is lost or broken keeps its row. */
  #isPurged(sha256: string): boolean {
    if (sha256.startsWith('purged:')) return true;
    return this.#store().readTx(
      (r) => r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([sha256]) === undefined,
    );
  }
  async holds(threadId: string, words: string): Promise<boolean> {
    const phrase = (plainWords(words) ?? []).join(' ');
    if (phrase === '') return false;
    const steps = this.#store().readTx((r) => threadsAbove(r, threadId).flatMap((id) => stepsIn(r, id)));
    for (const s of steps.filter(({ tool }) => readers.get(tool) !== undefined).slice(-MOST_SEARCHED)) {
      const said = await readJson<StoredCall>(this.#blobs(), s.blob).catch(() => null);
      const result = said?.result;
      if (result === undefined || result.isError || !result.labels.untrusted || result.labels.private)
        continue;
      // What stands in a field was typed there, and not said by the page.
      const lines = result.content.flatMap((b) => (b.type === 'text' ? b.text.split('\n') : []));
      const isField = (l: string): boolean =>
        /^\s*(?:- )?(?:textbox|searchbox|combobox|spinbutton)\b/.test(l);
      if (lines.some((l) => !isField(l) && ` ${(plainWords(l) ?? []).join(' ')} `.includes(` ${phrase} `)))
        return true;
    }
    return false;
  }

  /** The model got the two ends of a long result. What was left out between them counts too. */
  async #whole(s: ReadStep): Promise<ReadStep> {
    const { full } = s.result;
    if (full === undefined) return s;
    const text = new TextDecoder().decode(await readBlob(this.#blobs(), full));
    return { ...s, result: { ...s.result, content: [{ type: 'text', text }] } };
  }

  async tellsPlace(threadId: string, words: string): Promise<boolean> {
    const { own, steps } = this.#store().readTx((r) => {
      const threads = threadsAbove(r, threadId);
      const said = threads.flatMap((id) => messagesIn(r, id)).filter((m) => m.own);
      return {
        own: said.flatMap((m) => m.blocks.flatMap(ownParts)).join(' '),
        steps: threads
          .flatMap((id) => stepsIn(r, id))
          .filter((s) => readerOf(s.tool)?.streetsOf !== undefined),
      };
    });
    const streets: string[] = [];
    let isFound = false;
    for (const s of steps) {
      const read = await this.#stepOf(s)
        .then((x) => (x === null ? null : this.#whole(x)))
        .catch(() => undefined);
      if (read === undefined) return true;
      if (read === null || !read.result.labels.privateSources.includes(OWNER_PLACE)) continue;
      isFound = true;
      streets.push(...(readerOf(s.tool)?.streetsOf?.(read) ?? []));
    }
    return !isFound || streets.some((x) => namesStreet(words, x) && !namesStreet(own, x));
  }

  /** What stood in this thread since it was last emptied, and in those that gave it its task. */
  async #given(threadId: string, { all = false } = {}): Promise<Link[]> {
    const { messages, steps } = this.#store().readTx((r) => {
      const threads = threadsAbove(r, threadId);
      return {
        messages: threads.flatMap((id) => messagesIn(r, id)),
        steps: threads.flatMap((id) => stepsIn(r, id)),
      };
    });
    const said = await Promise.all(messages.map(async (m) => this.#inMessage(m)));
    const read: Link[][] = [];
    for (const s of steps) if (all || readerOf(s.tool)?.opens === true) read.push(await this.#inStep(s));
    return [...said, ...read].flat();
  }

  async #inMessage(m: { id: string; blocks: MessageBlock[]; own: boolean }): Promise<Link[]> {
    const links = m.blocks.map(async (b): Promise<Link[]> => {
      if (b.type === 'text') {
        const text = addressesIn(b.text).map((url) => ({ url, from: `message:${m.id}` }));
        if (!m.own) return text;
        const words = ownWords(b);
        const own = words.flatMap((w) => [addressIn(w) ?? [], addressesIn(w)].flat());
        // One with a bracket or a comma in it, which the words are cut at, is whole only in what the owner typed.
        const whole = new Set([...own, ...ownParts(b).flatMap(addressesIn)]);
        return [...[...whole].map((url) => ({ url, from: 'owner' })), ...text];
      }
      return b.type === 'attachment' ? this.#inFile(b.blob, b.mediaType) : [];
    });
    return (await Promise.all(links)).flat();
  }

  /** A file that the owner attached. One that a bot made is no source. */
  async #inFile(sha256: string, mediaType: string): Promise<Link[]> {
    if (!/^(?:text\/|application\/(?:json|xml)\b)/.test(mediaType)) return [];
    return this.#once(`file ${sha256}`, async () => {
      const text = new TextDecoder().decode(await readBlob(this.#blobs(), sha256)).slice(0, MAX_FILE);
      return addressesIn(text).map((url) => ({ url, from: `file:${sha256}` }));
    });
  }

  async #inStep(s: StoredStep): Promise<Link[]> {
    const linksOf = readerOf(s.tool)?.linksOf;
    if (linksOf === undefined) return [];
    return this.#once(`step ${s.id} ${s.blob}`, async () => {
      const said = await this.#stepOf(s);
      return said === null ? [] : linksOf(said);
    });
  }
  /** Null: it gave nothing. */
  async #stepOf(s: StoredStep): Promise<ReadStep | null> {
    const { call, result } = await readJson<StoredCall>(this.#blobs(), s.blob);
    if (result === undefined || result.isError) return null;
    return { tool: s.tool, operation: call.operation, args: call.args, result };
  }

  async #once(key: string, read: () => Promise<Link[]>): Promise<Link[]> {
    const there = this.#kept.get(key);
    if (there !== undefined) return there;
    // What cannot be read any more has given nothing, which is the stricter answer.
    const links = await read().catch(() => []);
    keep(this.#kept, key, links);
    return links;
  }
}
function keep<T>(all: Map<string, T>, key: string, value: T): void {
  if (all.size >= KEPT_STEPS) all.delete([...all.keys()][0] ?? '');
  all.set(key, value);
}

/** This thread first, then the one whose run gave it its task. */
export function threadsAbove(r: Reader, threadId: string): string[] {
  const all = [threadId];
  for (let level = 0; level < MAX_LEVELS; level++) {
    const above = r
      .prepare(
        `SELECT p.thread_id FROM runs c JOIN runs p ON p.id = c.parent_id
         WHERE c.thread_id = ? ORDER BY c.rowid DESC LIMIT 1`,
      )
      .get([all.at(-1) ?? '']);
    const id = above === undefined ? null : String(above['thread_id']);
    if (id === null || all.includes(id)) break;
    all.push(id);
  }
  return all;
}

/**
 * A pause and a compaction go on with what there was; only a reset begins with nothing (rule 27). For the steps, which
 * share no number with a session: the messages go by `atReset`.
 */
const SINCE = `ifnull((SELECT max(started_at) FROM sessions WHERE thread_id = ? AND reason = 'reset'), 0)`;

function messagesIn(r: Reader, id: string): { id: string; blocks: MessageBlock[]; own: boolean }[] {
  return r
    .prepare(
      `SELECT m.id, m.blocks, ${THEIR_MESSAGE} AS theirs FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND m.n > ${atReset('?1')}
       ORDER BY m.n DESC LIMIT ?2`,
    )
    .all([id, MAX_MESSAGES])
    .map((m) => ({
      ...{ id: String(m['id']), blocks: JSON.parse(String(m['blocks'])) as MessageBlock[] },
      // Words that are not theirs are a source like any other.
      own: m['theirs'] === 1,
    }));
}
/** What the owner wrote on a device of theirs, the newest first: in one talk since it was last emptied, or in a space. */
export function ownMessages(r: Reader, where: { threadId: string } | { space: string }): MessageBlock[][] {
  if ('threadId' in where) return messagesIn(r, where.threadId).flatMap((m) => (m.own ? [m.blocks] : []));
  return r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id JOIN threads t ON t.id = m.thread_id
       WHERE t.space = ? AND ${THEIR_MESSAGE}
       ORDER BY m.n DESC LIMIT ?`,
    )
    .all([where.space, MAX_MESSAGES])
    .map((m) => JSON.parse(String(m['blocks'])) as MessageBlock[]);
}
interface StoredStep {
  id: string;
  tool: string;
  blob: string;
}
/**
 * The steps of these tools in every thread of the task that this one belongs to: what a bot was told by the one that it
 * gave a part of its work counts as read by it. Each thread begins anew with a reset of its own.
 */
function stepsOfTask(r: Reader, threadId: string, tools: readonly string[], most: number): StoredStep[] {
  return r
    .prepare(
      `WITH RECURSIVE task (id) AS (
         VALUES (?1) UNION SELECT c.thread_id FROM task t JOIN runs p ON p.thread_id = t.id JOIN runs c ON c.parent_id = p.id)
       SELECT s.id, s.tool, s.result_blob FROM task t JOIN runs u ON u.thread_id = t.id JOIN steps s ON s.run_id = u.id
       WHERE s.kind = 'tool' AND s.status = 'done' AND s.result_blob IS NOT NULL
         AND EXISTS (SELECT 1 FROM json_each(?2) j WHERE s.tool GLOB j.value)
         AND s.started_at > ifnull((SELECT max(started_at) FROM sessions
           WHERE thread_id = t.id AND reason = 'reset'), 0)
       ORDER BY s.started_at DESC, s.id DESC LIMIT ?3`,
    )
    .all([threadsAbove(r, threadId).at(-1) ?? threadId, JSON.stringify(tools), most])
    .map((s) => ({ id: String(s['id']), tool: String(s['tool']), blob: String(s['result_blob']) }));
}
function stepsIn(r: Reader, id: string): StoredStep[] {
  return r
    .prepare(
      `SELECT s.id, s.tool, s.result_blob FROM steps s JOIN runs u ON u.id = s.run_id
       WHERE u.thread_id = ? AND s.kind = 'tool' AND s.status = 'done' AND s.result_blob IS NOT NULL
         AND s.started_at > ${SINCE}
       ORDER BY s.started_at DESC, s.n DESC LIMIT ?`,
    )
    .all([id, id, MAX_STEPS])
    .reverse()
    .map((s) => ({ id: String(s['id']), tool: String(s['tool']), blob: String(s['result_blob']) }));
}
