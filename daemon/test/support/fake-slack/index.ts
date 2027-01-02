import type { Json, JsonObject } from '@xinu/proto';
import { READ_SCOPES } from '../../../src/connectors/slack/descriptor.ts';
import { compareTs, tsAt } from '../../../src/connectors/slack/types.ts';
import type { FakeAuth } from '../fake-auth/server.ts';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';

// A Slack workspace on loopback. It answers as the public documents of the Web API say (read on 27 December 2026): a refusal
// is 200 with `ok: false`, lists come in pages, and each method has a limit of its own. Only a real workspace can prove that
// Slack itself does so (spike E5).

export const TEAM = 'T0ACORN';
export const OTHER_TEAM = 'T0BIRCH';
export const SITE = 'https://acorn.slack.com';

export interface Member {
  id: string;
  name: string;
  team?: string;
  guest?: true;
  bot?: true;
}
export interface Post {
  ts: string;
  /** Null: Slack itself says it, such as that somebody joined. */
  user: string | null;
  text: string;
  thread?: string;
  subtype?: string;
  edited?: true;
  files?: { name: string; mimetype: string; size: number }[];
  metadata?: Json;
  /** Asked for by a program with this body. */
  body?: JsonObject;
}
export interface Room {
  id: string;
  name: string;
  kind: 'public' | 'private' | 'dm' | 'group_dm';
  members: string[];
  external?: true;
  archived?: true;
  posts: Post[];
}
/** What a method answers in the place of its own answer. */
export interface Refusal {
  error?: string;
  status?: number;
  retryAfter?: number;
  stall?: Answer['stall'];
}
/** The least that Slack allows in a minute, as its documents name the tiers. */
const TIERS: Readonly<Record<string, number>> = {
  ...{ 'auth.test': 100, 'users.conversations': 50, 'conversations.info': 50, 'conversations.members': 100 },
  ...{ 'conversations.history': 50, 'conversations.replies': 50, 'users.info': 100, 'users.list': 20 },
  ...{ 'search.messages': 20, 'chat.postMessage': 60, 'chat.delete': 50, 'reactions.add': 50 },
};
const POSTS: ReadonlySet<string> = new Set(['chat.postMessage', 'chat.delete', 'reactions.add']);
const MINUTE = 60_000;

const said = (body: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(body) },
});

export class FakeSlack {
  readonly members = new Map<string, Member>();
  readonly rooms = new Map<string, Room>();
  /** Every question, in order. */
  readonly asked: { method: string; verb: string; args: Record<string, string>; at: number }[] = [];
  /** Messages that a program has posted, in order. */
  readonly posted: { room: string; post: Post }[] = [];
  readonly reactions: { room: string; ts: string; name: string; user: string }[] = [];
  readonly deleted: { room: string; ts: string }[] = [];
  /** The next answers to the methods that fit, in the place of the real ones. Nothing is done then. */
  readonly refusals: { when: RegExp; times: number; as: Refusal }[] = [];
  /** A post is done, and this is the answer to it all the same. */
  readonly thenSays: Refusal[] = [];
  /** Answers 429 above the tier of a method. */
  isStrict = false;
  /** Tokens of people cannot leave a mark on a message. */
  takesNoMark = false;
  /** Waited for before a method answers. */
  before: (method: string) => void | Promise<void> = () => undefined;
  readonly #auth: FakeAuth;
  readonly #now: () => number;
  readonly #ids = new Map<string, string>();
  #last = '0.000000';

  constructor(web: FixtureWeb, auth: FakeAuth, now: () => number) {
    [this.#auth, this.#now] = [auth, now];
    for (const method of Object.keys(TIERS))
      web.set(`slack.com/api/${method}`, (_, r) => this.#answer(method, r));
  }

  /** Whose account the sign-in of this person is. */
  is(person: { id: string }, member: Member): void {
    this.#ids.set(person.id, member.id);
    this.members.set(member.id, member);
  }
  add(...all: Member[]): void {
    for (const m of all) this.members.set(m.id, m);
  }
  room(id: string, name: string, members: string[], more: Partial<Room> = {}): Room {
    const kind = id.startsWith('D') ? 'dm' : 'public';
    const room: Room = { ...{ id, name, kind, members, posts: [] }, ...more };
    this.rooms.set(id, room);
    return room;
  }
  /** A time that is later than each before it, as Slack gives no two messages the same. */
  ts(at = this.#now()): string {
    const next = tsAt(at);
    if (compareTs(next, this.#last) > 0) this.#last = next;
    else {
      const [s = '0', f = '0'] = this.#last.split('.');
      this.#last = `${s}.${String(Number(f) + 1).padStart(6, '0')}`;
    }
    return this.#last;
  }
  /** Somebody writes there. `at`: a time that has passed, for what lies there already. */
  say(room: string, user: string | null, text: string, more: Partial<Post> & { at?: number } = {}): Post {
    const { at, ...rest } = more;
    const post: Post = { ts: at === undefined ? this.ts() : tsAt(at), user, text, ...rest };
    const { posts } = this.#roomOf(room);
    posts.push(post);
    posts.sort((x, y) => compareTs(x.ts, y.ts));
    return post;
  }
  /** `times`: of the methods that fit. */
  refuse(as: Refusal, { times = 1, when = /./ }: { times?: number; when?: RegExp } = {}): void {
    this.refusals.push({ when, times, as });
  }
  /** One of the next questions finds the line cut, and so do some after it: for a moment, or longer than anybody asks again. */
  breaks(random: (below: number) => number): void {
    let left = random(8);
    const times = [1, 2, 12][random(3)] ?? 1;
    this.before = () => {
      if (left-- === 0) this.refuse({ stall: 'cut' }, { times });
    };
  }
  /** The line holds again. */
  mends(): void {
    this.before = () => undefined;
    this.refusals.length = 0;
  }
  /** Whatever changed something, or tried to. */
  writes(): string[] {
    return this.asked.filter((a) => a.verb !== 'GET').map((a) => a.method);
  }
  #roomOf(id: string): Room {
    const room = this.rooms.get(id);
    if (room === undefined) throw new Error(`there is no room ${id}`);
    return room;
  }

  async #answer(method: string, r: Asked): Promise<Answer> {
    const url = new URL(`https://slack.com${r.path}`);
    const isPost = POSTS.has(method);
    const body = isPost && r.body !== '' ? (JSON.parse(r.body) as JsonObject) : {};
    const args = Object.fromEntries(
      isPost
        ? Object.entries(body).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
        : url.searchParams,
    );
    const now = this.#now();
    const recent = this.asked.filter((a) => a.method === method && a.at > now - MINUTE).length;
    this.asked.push({ method, verb: r.method, args, at: now });
    await this.before(method);
    // A token has no place in an address, and a change none in a question that may be asked twice.
    if (url.searchParams.has('token') || r.method !== (isPost ? 'POST' : 'GET'))
      return said({ ok: false, error: 'invalid_post_type' });
    if (isPost && !/^application\/json; ?charset=utf-8$/.test(r.headers['content-type'] ?? ''))
      return said({ ok: false, error: 'invalid_post_type' });
    const refusal = this.refusals.find((x) => x.times > 0 && x.when.test(method));
    if (refusal !== undefined) {
      refusal.times -= 1;
      return refused(refusal.as);
    }
    if (this.isStrict && recent >= (TIERS[method] ?? 1)) return refused({ status: 429, retryAfter: 30 });
    const grant = this.#auth.grantOf(r);
    const me = grant === null ? undefined : this.#ids.get(grant.person.id);
    if (grant === null || me === undefined) return said({ ok: false, error: 'invalid_auth' });
    const lacks = scopeFor(method, args, (id) => this.rooms.get(id)?.kind);
    if (lacks !== null && !grant.scopes.includes(lacks))
      return said({ ok: false, error: 'missing_scope', needed: lacks, provided: grant.scopes.join(',') });
    const given = this.#do(method, args, body, me);
    const then = isPost && given['ok'] === true ? this.thenSays.shift() : undefined;
    return then === undefined ? said(given) : refused(then);
  }

  #do(method: string, a: Record<string, string>, body: JsonObject, me: string): JsonObject {
    const no = (error: string): JsonObject => ({ ok: false, error });
    const room = this.rooms.get(a['channel'] ?? '');
    // Somebody who is not in a private conversation is not even told that it is there.
    const canSee = room !== undefined && (room.kind === 'public' || room.members.includes(me));
    switch (method) {
      case 'auth.test': {
        const { name = '' } = this.members.get(me) ?? {};
        return { ok: true, url: `${SITE}/`, team: 'Acorn', user: name, team_id: TEAM, user_id: me };
      }
      case 'users.conversations': {
        const kinds = (a['types'] ?? 'public_channel').split(',');
        const mine = [...this.rooms.values()].filter(
          (x) =>
            x.members.includes(me) &&
            kinds.includes(TYPE_OF[x.kind]) &&
            !(a['exclude_archived'] === 'true' && x.archived === true),
        );
        // It says neither how many are in one nor that the owner is.
        return paged(
          mine.map((x) => this.#roomFacts(x, me)),
          'channels',
          a,
        );
      }
      case 'conversations.info':
        return room === undefined || !canSee
          ? no('channel_not_found')
          : {
              ok: true,
              channel: {
                ...this.#roomFacts(room, me),
                ...(room.kind === 'dm' ? {} : { is_member: room.members.includes(me) }),
                ...(a['include_num_members'] === 'true' ? { num_members: room.members.length } : {}),
              },
            };
      case 'conversations.members':
        return room === undefined || !canSee ? no('channel_not_found') : paged(room.members, 'members', a);
      case 'conversations.history':
        if (room === undefined || !canSee) return no('channel_not_found');
        return paged(
          this.#within(
            room.posts.filter((p) => p.thread === undefined || p.subtype === 'thread_broadcast'),
            a,
          )
            .toReversed()
            .map((p) => this.#postFacts(room, p, a)),
          'messages',
          a,
        );
      case 'conversations.replies': {
        if (room === undefined || !canSee) return no('channel_not_found');
        const named = room.posts.find((p) => p.ts === a['ts']);
        const root = named?.thread ?? named?.ts;
        if (root === undefined) return no('thread_not_found');
        const first = room.posts.filter((p) => p.ts === root);
        const replies = this.#within(
          room.posts.filter((p) => p.thread === root),
          a,
        );
        return paged(
          [...first, ...replies].map((p) => this.#postFacts(room, p, a)),
          'messages',
          a,
        );
      }
      case 'users.info': {
        const m = this.members.get(a['user'] ?? '');
        return m === undefined ? no('user_not_found') : { ok: true, user: personFacts(m) };
      }
      case 'users.list':
        return paged([...this.members.values()].map(personFacts), 'members', a);
      case 'search.messages':
        return this.#search(a, me);
      case 'chat.postMessage': {
        if (room === undefined || !canSee) return no('channel_not_found');
        if (!room.members.includes(me)) return no('not_in_channel');
        if (room.archived === true) return no('is_archived');
        if (body['metadata'] !== undefined && this.takesNoMark) return no('metadata_must_be_sent_from_app');
        const thread = a['thread_ts'];
        const post = this.say(room.id, me, a['text'] ?? '', {
          ...(thread === undefined ? {} : { thread }),
          ...(body['metadata'] === undefined ? {} : { metadata: body['metadata'] }),
          body,
        });
        this.posted.push({ room: room.id, post });
        return { ok: true, channel: room.id, ts: post.ts, message: this.#postFacts(room, post, a) };
      }
      case 'chat.delete': {
        const at = room?.posts.findIndex((p) => p.ts === a['ts']) ?? -1;
        const post = room?.posts[at];
        if (room === undefined || post === undefined) return no('message_not_found');
        if (post.user !== me) return no('cant_delete_message');
        room.posts.splice(at, 1);
        this.deleted.push({ room: room.id, ts: post.ts });
        return { ok: true, channel: room.id, ts: post.ts };
      }
      default: {
        const [ts = '', name = ''] = [a['timestamp'], a['name']];
        if (room?.posts.some((p) => p.ts === ts) !== true) return no('message_not_found');
        if (this.reactions.some((x) => x.ts === ts && x.name === name && x.user === me))
          return no('already_reacted');
        this.reactions.push({ room: room.id, ts, name, user: me });
        return { ok: true };
      }
    }
  }

  /** `oldest` and `latest` are outside, unless `inclusive` says otherwise. */
  #within(all: Post[], a: Record<string, string>): Post[] {
    const { oldest = '0', latest, inclusive } = a;
    const edge = inclusive === 'true' ? 0 : 1;
    return all.filter(
      (p) => compareTs(p.ts, oldest) >= edge && (latest === undefined || compareTs(latest, p.ts) >= edge),
    );
  }
  #roomFacts(x: Room, me: string): JsonObject {
    const other = x.members.find((m) => m !== me) ?? me;
    return {
      id: x.id,
      ...(x.kind === 'dm' ? { is_im: true, user: other } : { name: x.name }),
      ...(x.kind === 'group_dm' ? { is_mpim: true, is_private: true } : {}),
      ...(x.kind === 'private' ? { is_private: true } : {}),
      ...(x.kind === 'public' ? { is_channel: true } : {}),
      is_archived: x.archived === true,
      ...(x.external === true
        ? { is_ext_shared: true, is_shared: true, connected_team_ids: [TEAM, OTHER_TEAM] }
        : {}),
    };
  }
  #postFacts(x: Room, p: Post, a: Record<string, string>): JsonObject {
    const replies = x.posts.filter((r) => r.thread === p.ts);
    const latest = replies.at(-1)?.ts;
    const isShown = a['include_all_metadata'] === 'true' && p.metadata !== undefined;
    return {
      ...{ type: 'message', ts: p.ts, text: p.text },
      ...(p.user === null ? {} : { user: p.user }),
      ...(p.subtype === undefined ? {} : { subtype: p.subtype }),
      ...(p.thread === undefined ? {} : { thread_ts: p.thread }),
      ...(latest === undefined ? {} : { thread_ts: p.ts, reply_count: replies.length, latest_reply: latest }),
      ...(p.edited === true ? { edited: { user: p.user, ts: p.ts } } : {}),
      ...(p.files === undefined ? {} : { files: p.files }),
      ...(isShown ? { metadata: p.metadata } : {}),
    };
  }
  /** Words, and `from:<@id>`. It finds in every conversation that this person can open, joined or not. */
  #search({ query = '', count = '20', page = '1' }: Record<string, string>, me: string): JsonObject {
    const from = /from:<@([A-Z0-9]+)>/.exec(query)?.[1];
    // Of both days Slack gives nothing. Its day is that of the workspace, and here that of London.
    const date = (name: string): string | undefined =>
      new RegExp(`${name}:(\\d{4}-\\d{2}-\\d{2})`).exec(query)?.[1];
    const [after = '', before = '9999'] = [date('after'), date('before')];
    const dayOf = (p: Post): string => new Date(Number(p.ts) * 1000).toISOString().slice(0, 10);
    const words = query
      .replace(/(?:from|after|before):\S+/g, '')
      .trim()
      .toLowerCase();
    const hits = [...this.rooms.values()]
      .filter((x) => x.kind === 'public' || x.members.includes(me))
      .flatMap((x) => x.posts.map((p) => ({ x, p })))
      .filter(({ p }) => p.subtype === undefined && (from === undefined || p.user === from))
      .filter(({ p }) => p.text.toLowerCase().includes(words) && dayOf(p) > after && dayOf(p) < before)
      .sort((l, r) => compareTs(r.p.ts, l.p.ts));
    const [size, at] = [Number(count), Number(page)];
    const matches = hits.slice((at - 1) * size, at * size).map(({ x, p }) => ({
      ...{ ts: p.ts, text: p.text, channel: { id: x.id, name: x.name } },
      ...(p.user === null ? {} : { user: p.user }),
      permalink: `${SITE}/archives/${x.id}/p${p.ts.replace('.', '')}${p.thread === undefined ? '' : `?thread_ts=${p.thread}`}`,
    }));
    return { ok: true, query, messages: { total: hits.length, matches } };
  }
}

const TYPE_OF = {
  ...{ public: 'public_channel', private: 'private_channel' },
  ...{ group_dm: 'mpim', dm: 'im' },
} as const;
const personFacts = (m: Member): JsonObject => ({
  ...{ id: m.id, name: m.name.toLowerCase().replaceAll(' ', '.'), team_id: m.team ?? TEAM },
  profile: { display_name: m.name, real_name: m.name },
  ...(m.guest === true ? { is_restricted: true } : {}),
  ...(m.bot === true ? { is_bot: true } : {}),
  ...(m.team !== undefined && m.team !== TEAM ? { is_stranger: true } : {}),
});
/** A page of a list, with a word for the next one that says nothing by itself. */
function paged(
  all: readonly Json[],
  name: string,
  { limit = '100', cursor }: Record<string, string>,
): JsonObject {
  const from = cursor === undefined ? 0 : Number(Buffer.from(cursor, 'base64').toString().split(':')[1]);
  const to = from + Math.min(1000, Number(limit));
  const next = to < all.length ? Buffer.from(`next:${to}`).toString('base64') : '';
  return {
    ...{ ok: true, [name]: all.slice(from, to), has_more: next !== '' },
    response_metadata: { next_cursor: next },
  };
}
/** The right that a method takes; of a conversation it depends on its kind. */
function scopeFor(
  method: string,
  a: Record<string, string>,
  kindOf: (id: string) => Room['kind'] | undefined,
): string | null {
  const kinds = { public: 'channels', private: 'groups', group_dm: 'mpim', dm: 'im' } as const;
  const of = kinds[kindOf(a['channel'] ?? '') ?? 'public'];
  if (method === 'conversations.history' || method === 'conversations.replies') return `${of}:history`;
  if (method === 'conversations.info' || method === 'conversations.members') return `${of}:read`;
  const others: Readonly<Record<string, string>> = {
    ...{ 'users.conversations': 'channels:read', 'users.info': 'users:read', 'users.list': 'users:read' },
    ...{ 'search.messages': 'search:read', 'chat.postMessage': 'chat:write', 'chat.delete': 'chat:write' },
    'reactions.add': 'reactions:write',
  };
  return others[method] ?? null;
}
function refused({ error = 'internal_error', status = 200, retryAfter, stall }: Refusal): Answer {
  return {
    ...said({ ok: false, error: status === 429 ? 'ratelimited' : error }, status),
    ...(retryAfter === undefined ? {} : { headers: { 'retry-after': String(retryAfter) } }),
    ...(stall === undefined ? {} : { stall }),
  };
}

export const [OWNER, DANA, KIM, ANN, PAT, LEE] = [
  'U0SAM',
  'U0DANA',
  'U0KIM',
  'U0ANN',
  'U0PAT',
  'U0LEE',
] as const;
/** People and conversations that nobody has: the owner is in all of them but one. */
export function acorn(slack: FakeSlack, owner: { id: string }): void {
  slack.is(owner, { id: OWNER, name: 'Sam Doe' });
  slack.add(
    { id: DANA, name: 'Dana Reed' },
    { id: KIM, name: 'Kim Lee' },
    { id: ANN, name: 'Ann Moss' },
    { id: PAT, name: 'Pat Guest', guest: true },
    { id: LEE, name: 'Lee Birch', team: OTHER_TEAM },
  );
  slack.room('C0TEAM', 'team', [OWNER, DANA, KIM]);
  slack.room('C0PLAN', 'planning', [OWNER, DANA, KIM, ANN], { kind: 'private' });
  slack.room('C0ELSE', 'elsewhere', [DANA, KIM]);
  slack.room('D0DANA', '', [OWNER, DANA]);
}
/** The rights that reading takes, for a test that leaves one out. */
export { READ_SCOPES };
