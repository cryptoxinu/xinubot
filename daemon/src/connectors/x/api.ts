import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Got, Http } from '../../web/http.ts';
import { isObject, jsonOf, listIn, objectIn, textIn } from '../shared/api-reader.ts';
import type { Held, Meter, Payer } from './meter.ts';
import { XUnsure, refusalOf } from './refusals.ts';
import { newestOf } from './seen.ts';
import type { Units, XRequest } from './table.ts';

/** The only place that ever sees a token of X. */
export const X_ORIGIN = 'https://api.x.com';
const ANSWER_MS = 30_000;
const MOST_BYTES = 8 * 1024 * 1024;
/** X gives no fewer on a page, and bills what it gives. */
const LEAST = { mine: 5, replies: 5, conversation: 10 } as const;
const FIELDS = [
  ...['created_at', 'author_id', 'conversation_id', 'referenced_tweets', 'entities', 'attachments'],
  ...['edit_controls', 'edit_history_tweet_ids', 'note_tweet'],
].join(',');

/** A post as X gave it. Its text and every name in it are of somebody outside, the owner's own posts too. */
export interface XPost {
  id: string;
  text: string;
  at: number | null;
  authorId: string;
  /** Without the "@", and only where names were asked for. */
  author?: string;
  conversationId: string;
  answers?: string;
  quotes?: string;
  repost?: boolean;
  attached?: true;
  urls?: { short: string; expanded: string }[];
  /** Whom X itself lists as named in it. */
  named: { id: string; handle: string }[];
  /** Every version of it, the oldest first. */
  versions: string[];
  /** Whether X still lets it be corrected. Null: X did not say. */
  edits: { until: number; left: number; may: boolean } | null;
}
export interface XPerson {
  id: string;
  handle: string;
  name: string;
}
/** A picture that lies at X already. */
export interface Outgoing {
  text: string;
  answers?: string;
  edits?: string;
  media: readonly string[];
  /** A model has made one of its pictures. */
  madeWithAi?: boolean;
}
/** Under whose name, at whose cost and until when a request runs. */
export interface Going {
  by: Payer;
  /** The run may have ended (`Meter.hold`). */
  beside?: boolean;
  /** It is the owner's own act, such as a sign-in (`Meter.hold`). */
  isTheirs?: boolean;
}

/** An id as X writes them. One that a model made up leads to no other place. */
export function postId(id: string): string {
  if (!/^[0-9]{1,20}$/.test(id)) throw new XinuError('not_found', 'there is no such post on X');
  return id;
}

interface Call {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  query?: Readonly<Record<string, string | number>>;
  body?: JsonObject;
  headers?: Record<string, string>;
  q: XRequest;
  counted(body: JsonObject): Units;
  /** Right before the first byte leaves. When it throws, nothing ever does. */
  onLine?: () => void;
}

/**
 * X's own interface. Each request reserves its price first and goes out exactly once: none is tried again here, a reading
 * one neither, as X may bill it twice.
 */
export class XApi {
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Clock;
  readonly #meter: Meter;
  readonly #remember: (versions: string[][]) => void;
  constructor(o: {
    http: Pick<Http, 'ask'>;
    clock: Clock;
    meter: Meter;
    remember: (versions: string[][]) => void;
  }) {
    this.#remember = o.remember;
    [this.#http, this.#clock, this.#meter] = [o.http, o.clock, o.meter];
  }

  /**
   * Who is signed in. A connection asks once, when the owner signs in. `g` is null before the first run of all: there is
   * nothing yet under which it could count, so only its price has to be known.
   */
  async who(c: Credentials, g: Going | null): Promise<XPerson> {
    const got = await this.#ask(c, g, {
      ...{ method: 'GET', path: '/2/users/me', q: { op: 'who' } },
      counted: () => ({ x_user_read: 1 }),
    });
    const me = personOf(objectIn(got, 'data'));
    if (me === null) throw unreadable();
    return me;
  }

  #posts(got: JsonObject): XPost[] {
    const posts = postsIn(got);
    const histories = posts.map((p) => p.versions).filter((ids) => ids.length > 1);
    if (histories.length > 0) this.#remember(histories);
    return posts;
  }

  /** The newest posts of the account itself. */
  async mine(c: Credentials, me: string, limit: number, own: boolean, g: Going): Promise<XPost[]> {
    const most = Math.max(LEAST.mine, limit);
    const got = await this.#ask(c, g, {
      ...{ method: 'GET', path: `/2/users/${postId(me)}/tweets` },
      query: { max_results: most, 'tweet.fields': FIELDS },
      q: { op: 'mine', limit: most, ownApp: own },
      counted: (b) => ({ [own ? 'x_own_read' : 'x_read']: listIn(b, 'data').length }),
    });
    return this.#posts(got).slice(0, limit);
  }
  /** The newest posts that name the account, as X lists them. */
  async naming(
    c: Credentials,
    me: string,
    limit: number,
    o: { own: boolean; names: boolean },
    g: Going,
  ): Promise<XPost[]> {
    const most = Math.max(LEAST.replies, limit);
    const got = await this.#ask(c, g, {
      ...{ method: 'GET', path: `/2/users/${postId(me)}/mentions` },
      query: { max_results: most, 'tweet.fields': FIELDS, ...namesAsked(o.names) },
      q: { op: 'replies', limit: most, ownApp: o.own, names: o.names },
      counted: (b) => ({
        ...{ [o.own ? 'x_own_read' : 'x_read']: listIn(b, 'data').length },
        ...namesCounted(b),
      }),
    });
    return this.#posts(got).slice(0, limit);
  }
  /** What was said under one post in the last seven days, which is as far back as this search of X reaches. */
  async conversation(
    c: Credentials,
    root: string,
    limit: number,
    o: { names: boolean },
    g: Going,
  ): Promise<XPost[]> {
    const most = Math.max(LEAST.conversation, limit);
    const got = await this.#ask(c, g, {
      ...{ method: 'GET', path: '/2/tweets/search/recent' },
      query: {
        ...{ query: `conversation_id:${postId(root)}`, max_results: most, 'tweet.fields': FIELDS },
        ...namesAsked(o.names),
      },
      q: { op: 'conversation', limit: most, names: o.names },
      counted: (b) => ({ x_read: listIn(b, 'data').length, ...namesCounted(b) }),
    });
    return this.#posts(got).slice(0, limit);
  }
  /** One post as it stands now. `correction`: it is the account's, read before a correction. */
  async one(c: Credentials, id: string, o: { names?: boolean; correction?: true }, g: Going): Promise<XPost> {
    const names = o.names === true;
    const got = await this.#ask(c, g, {
      ...{ method: 'GET', path: `/2/tweets/${postId(id)}` },
      query: { 'tweet.fields': FIELDS, ...namesAsked(names) },
      q: o.correction === true ? { op: 'look' } : { op: 'conversation', limit: 1, names },
      counted: (b) => ({ x_read: isObject(b['data']) ? 1 : 0, ...namesCounted(b) }),
    });
    const [post] = this.#posts(got);
    // X says 200 with an error in it for a post that is gone or hidden.
    if (post === undefined) throw new XinuError('not_found', 'this post is not available on X');
    return post;
  }

  /** A lookup by an earlier id can return that version with the latest id only in its history. */
  async current(c: Credentials, id: string, g: Going): Promise<XPost> {
    const first = await this.one(c, id, { names: true }, g);
    const latest = newestOf(first);
    const post = first.id === latest ? first : await this.one(c, latest, { names: true }, g);
    if (post.id !== newestOf(post) || (post.id !== id && !post.versions.includes(id)))
      throw new XinuError('conflict', 'the post changed again, so read it once more');
    return post;
  }

  /**
   * One post, one answer or one correction. `key` goes along and may be ignored by X, so it never justifies a second
   * request. Whatever is thrown but `XUnsure` proves that nothing stands there.
   */
  async post(
    c: Credentials,
    p: Outgoing,
    /** `mine`: it goes under a post of the account itself, which X bills as any new one. */
    o: { key: string; link: boolean; mine?: boolean; claim: () => void },
    g: Going,
  ): Promise<string> {
    const op =
      p.edits !== undefined ? 'correction' : p.answers !== undefined && o.mine !== true ? 'answer' : 'post';
    const q: XRequest = { op, link: o.link };
    const got = await this.#ask(c, g, {
      ...{ method: 'POST', path: '/2/tweets', q },
      headers: { 'idempotency-key': o.key },
      body: {
        text: p.text,
        ...(p.answers === undefined ? {} : { reply: { in_reply_to_tweet_id: postId(p.answers) } }),
        ...(p.edits === undefined ? {} : { edit_options: { previous_post_id: postId(p.edits) } }),
        ...(p.media.length === 0 ? {} : { media: { media_ids: [...p.media] } }),
        ...(p.madeWithAi === true ? { made_with_ai: true } : {}),
      },
      counted: () => this.#one(q),
      onLine: o.claim,
    });
    const id = textIn(objectIn(got, 'data'), 'id');
    // X took it and did not say what it calls it.
    if (!/^[0-9]{1,20}$/.test(id)) throw new XUnsure();
    return id;
  }
  async takeBack(c: Credentials, id: string, g: Going): Promise<void> {
    const got = await this.#ask(c, g, {
      ...{ method: 'DELETE', path: `/2/tweets/${postId(id)}`, q: { op: 'delete_own' } },
      counted: () => ({ x_delete: 1 }),
    });
    if (objectIn(got, 'data')?.['deleted'] !== true) throw new XUnsure();
  }

  /** Puts a picture at X, where nobody sees it until a post names it. */
  async upload(c: Credentials, bytes: Uint8Array, g: Going): Promise<string> {
    const got = await this.#ask(c, g, {
      ...{ method: 'POST', path: '/2/media/upload', q: { op: 'media' } },
      body: {
        media: Buffer.from(bytes).toString('base64'),
        media_category: 'tweet_image',
      },
      counted: () => ({ x_media: 1 }),
    });
    const id = textIn(objectIn(got, 'data'), 'id');
    if (!/^[0-9]{1,20}$/.test(id)) throw unreadable();
    return id;
  }
  async describe(c: Credentials, media: string, words: string, g: Going): Promise<void> {
    await this.#ask(c, g, {
      ...{ method: 'POST', path: '/2/media/metadata', q: { op: 'media_note' } },
      body: { id: media, metadata: { alt_text: { text: words } } },
      counted: () => ({ x_media_note: 1 }),
    });
  }

  #one({ op, link = false }: XRequest): Units {
    return link ? { x_post_create_link: 1 } : op === 'answer' ? { x_reply_called: 1 } : { x_post_create: 1 };
  }

  async #ask(c: Credentials, g: Going | null, call: Call): Promise<JsonObject> {
    const held = g === null ? this.#meter.uncounted(call.q) : this.#meter.hold(g.by, call.q, g);
    let got: Got;
    const line = { stands: false };
    try {
      got = await this.#line(c, call, () => {
        call.onLine?.();
        line.stands = true;
      });
    } catch (e) {
      this.#over(held, line.stands);
      if (call.method === 'GET') throw e;
      if (line.stands) throw new XUnsure();
      // A claim that was refused, or a token that could not be had, says so itself.
      throw e instanceof XinuError && !['timeout', 'tool_failed'].includes(e.code)
        ? e
        : new EffectNotApplied();
    }
    const { status } = got;
    if (status >= 200 && status < 300) {
      const body = jsonOf(got.body);
      if (!isObject(body)) {
        held.unknown();
        throw call.method === 'GET' ? unreadable() : new XUnsure();
      }
      held.spent(call.counted(body));
      return body;
    }
    if (status >= 400 && status < 500 && status !== 408) {
      held.nothing();
      throw refusalOf(got, this.#clock.now(), call.q.op === 'answer');
    }
    held.unknown();
    throw call.method === 'GET'
      ? new XinuError('provider_error', 'X did not answer', { status })
      : new XUnsure();
  }
  #over(held: Held, stood: boolean): void {
    if (stood) held.unknown();
    else held.nothing();
  }

  async #line(
    c: Credentials,
    { method, path, query = {}, body, headers }: Pick<Call, 'method' | 'path' | 'query' | 'body' | 'headers'>,
    onLine: () => void,
  ): Promise<Got> {
    const url = new URL(path, X_ORIGIN);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const token = await c.token();
    return this.#http.ask({
      ...{ url, method, asker: { credentialId: 'x' }, totalMs: ANSWER_MS, maxBytes: MOST_BYTES, onLine },
      signal: c.signal ?? new AbortController().signal,
      headers: {
        ...{ accept: 'application/json', ...headers, authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
}

const unreadable = (): XinuError => new XinuError('provider_error', 'X gave an answer that nobody can read');
const namesAsked = (names: boolean): Record<string, string> =>
  names ? { expansions: 'author_id', 'user.fields': 'username,name' } : {};
const namesCounted = (b: JsonObject): Units => {
  const n = listIn(objectIn(b, 'includes'), 'users').length;
  return n === 0 ? {} : { x_user_read: n };
};

const HANDLE = /^[A-Za-z0-9_]{1,30}$/;
function personOf(o: JsonObject | undefined): XPerson | null {
  const [id, handle] = [textIn(o, 'id'), textIn(o, 'username')];
  return /^[0-9]{1,20}$/.test(id) && HANDLE.test(handle) ? { id, handle, name: textIn(o, 'name') } : null;
}
/** The posts of an answer, in its order. One that nobody can read is left out. */
function postsIn(body: JsonObject): XPost[] {
  const people = new Map(
    listIn(objectIn(body, 'includes'), 'users').flatMap((u) => {
      const p = personOf(u);
      return p === null ? [] : [[p.id, p.handle] as const];
    }),
  );
  const data = body['data'];
  const all = isObject(data) ? [data] : listIn(body, 'data');
  return all.flatMap((o) => postOf(o, people) ?? []);
}
function postOf(o: JsonObject, people: ReadonlyMap<string, string>): XPost | null {
  const [id, authorId] = [textIn(o, 'id'), textIn(o, 'author_id')];
  if (!/^[0-9]{1,20}$/.test(id)) return null;
  const at = Date.parse(textIn(o, 'created_at'));
  const about = listIn(o, 'referenced_tweets');
  const referred = (type: string): string | undefined => {
    const found = textIn(
      about.find((x) => textIn(x, 'type') === type),
      'id',
    );
    return /^[0-9]{1,20}$/.test(found) ? found : undefined;
  };
  const [answers, quotes, author] = [referred('replied_to'), referred('quoted'), people.get(authorId)];
  const history = o['edit_history_tweet_ids'];
  // One original and at most five edits. Never retain arbitrary response text as an id.
  const versions =
    Array.isArray(history) &&
    history.length <= 6 &&
    history.includes(id) &&
    history.every((v): v is string => typeof v === 'string' && /^[0-9]{1,20}$/.test(v))
      ? history
      : [id];
  const note = objectIn(o, 'note_tweet');
  const entities = objectIn(note, 'entities') ?? objectIn(o, 'entities');
  const urls = listIn(entities, 'urls').map((u) => ({
    short: textIn(u, 'url'),
    expanded: textIn(u, 'expanded_url'),
  }));
  return {
    ...(o['attachments'] === undefined ? {} : { attached: true as const }),
    ...(urls.length === 0 ? {} : { urls }),
    ...{ id, authorId, at: Number.isNaN(at) ? null : at },
    text: textIn(note, 'text') || textIn(o, 'text'),
    conversationId: textIn(o, 'conversation_id') || id,
    ...(author === undefined ? {} : { author }),
    ...(answers === undefined ? {} : { answers }),
    ...(quotes === undefined ? {} : { quotes }),
    ...(referred('retweeted') === undefined ? {} : { repost: true }),
    named: listIn(objectIn(o, 'entities'), 'mentions').flatMap((m) => {
      const [who, handle] = [textIn(m, 'id'), textIn(m, 'username')];
      return HANDLE.test(handle) ? [{ id: who, handle }] : [];
    }),
    versions,
    edits: editsOf(objectIn(o, 'edit_controls')),
  };
}
function editsOf(o: JsonObject | undefined): XPost['edits'] {
  const until = Date.parse(textIn(o, 'editable_until'));
  const left = o?.['edits_remaining'];
  if (Number.isNaN(until) || typeof left !== 'number') return null;
  return { until, left, may: o?.['is_edit_eligible'] === true };
}
