import type { JsonObject } from '@xinu/proto';
import type { Clock } from '../../../src/ports.ts';
import type { FakeAuth, Person } from '../fake-auth/server.ts';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';

/** A post at the stand-in. A correction is a new version with an id of its own, and all of them share `history`. */
export interface FakePost {
  id: string;
  author: string;
  text: string;
  at: number;
  answers?: string;
  quotes?: string;
  conversation: string;
  /** Whom X lists as named. An answer names whoever it answers, unless a test takes that away. */
  names: string[];
  history: string[];
  key?: string;
  media: string[];
  urls?: { url: string; expanded_url: string }[];
  madeWithAi: boolean;
  gone: boolean;
}
interface User {
  id: string;
  handle: string;
  name: string;
}
export interface FakeRequest {
  method: string;
  path: string;
  body: JsonObject;
  key: string | undefined;
  scopes: string[];
}
/** What befalls the next request that fits. */
export interface Trouble {
  on?: (r: FakeRequest) => boolean;
  /** `lost`: X does it, and its answer never comes. `before`: X breaks off and has done nothing. */
  does: 'lost' | 'before' | { status: number; body?: JsonObject; headers?: Record<string, string> };
  /** How often; once without it. */
  times?: number;
}

const HALF_HOUR = 30 * 60_000;
const MOST_EDITS = 5;
const json = (body: JsonObject, status = 200, headers: Record<string, string> = {}): Answer => ({
  ...{ status, type: 'application/json', headers, body: JSON.stringify(body) },
});
/** As X writes a refusal. */
export const problem = (status: number, title: string, detail: string, type = 'about:blank'): JsonObject => ({
  ...{ title, detail, type, status },
});
export const NOT_CALLED = problem(
  403,
  'Forbidden',
  'Reply to this conversation is not allowed because you have not been mentioned or otherwise engaged by the author of the post you are replying to.',
);
export const NO_CREDIT = problem(
  402,
  'CreditsDepleted',
  'Your enrolled account does not have any credits to fulfill this request.',
  'https://api.x.com/2/problems/credits',
);

/** X's own interface as its public pages describe it (27 December 2026). It ignores `Idempotency-Key` unless told not to. */
export class FakeX {
  readonly posts: FakePost[] = [];
  readonly users = new Map<string, User>();
  readonly requests: FakeRequest[] = [];
  readonly troubles: Trouble[] = [];
  /** Honours the key, as X does "when enabled". */
  honoursKeys = false;
  /** Waited for before a request is answered. */
  before: (r: FakeRequest) => Promise<void> = () => Promise.resolve();
  readonly #auth: FakeAuth;
  readonly #clock: Clock;
  #ids = 1_000_000;

  constructor(web: FixtureWeb, clock: Clock, auth: FakeAuth) {
    [this.#auth, this.#clock] = [auth, clock];
    web.set('api.x.com/*', (_, r) => this.#asked(r));
  }

  person(p: Pick<Person, 'id' | 'email'>, handle = p.email.split('@')[0] ?? 'who', name = handle): User {
    const user = { id: p.id.replace(/\D/g, '').padStart(4, '7'), handle, name };
    this.users.set(user.id, user);
    return user;
  }
  /** Somebody has posted, by hand or anywhere else. */
  add(p: { by: User; text: string; at?: number } & Partial<FakePost>, postId?: string): FakePost {
    this.#ids += 1;
    const id = postId ?? String(this.#ids);
    const above = this.posts.find((x) => x.id === p.answers);
    const post: FakePost = {
      ...{ at: this.#clock.now(), names: above === undefined ? [] : [above.author], history: [id] },
      ...{ media: [], madeWithAi: false, gone: false, conversation: above?.conversation ?? id },
      ...p,
      ...{ id, author: p.by.id, text: p.text },
    };
    this.posts.push(post);
    return post;
  }
  /** Somebody corrects a post by hand, on another device. */
  edit(id: string, text: string): FakePost {
    const old = this.posts.find((p) => p.id === id);
    if (old === undefined) throw new Error('there is no such post');
    const by = this.users.get(old.author);
    if (by === undefined) throw new Error('nobody wrote it');
    const next = this.add({ ...old, by, text, at: old.at });
    next.history = [...old.history, next.id];
    for (const p of this.posts) if (next.history.includes(p.id)) p.history = next.history;
    return next;
  }
  /** What stands there now: the newest version of each post that nobody took back. */
  standing(by?: User): FakePost[] {
    return this.posts.filter(
      (p) => !p.gone && p.history.at(-1) === p.id && (by === undefined || p.author === by.id),
    );
  }
  /** The requests that may change something there. */
  writes(): FakeRequest[] {
    return this.requests.filter((r) => r.method !== 'GET');
  }

  async #asked(r: Asked): Promise<Answer> {
    const grant = this.#auth.grantOf(r);
    const type = String(r.headers['content-type'] ?? '');
    const one: FakeRequest = {
      ...{ method: r.method, path: r.path, scopes: grant?.scopes ?? [] },
      body: type.startsWith('application/json') && r.body !== '' ? (JSON.parse(r.body) as JsonObject) : {},
      key: r.headers['idempotency-key'] as string | undefined,
    };
    this.requests.push(one);
    await this.before(one);
    const met = this.troubles.find((x) => (x.times ?? 1) > 0 && (x.on?.(one) ?? true));
    if (met !== undefined) met.times = (met.times ?? 1) - 1;
    if (met !== undefined && typeof met.does === 'object')
      return json(met.does.body ?? {}, met.does.status, met.does.headers);
    if (met?.does === 'before') return { stall: 'cut', body: 'nothing' };
    const said = grant === null ? json({ title: 'Unauthorized' }, 401) : this.#answer(one, grant.person);
    return met?.does === 'lost' ? { stall: 'cut', body: 'nothing' } : said;
  }

  #answer(r: FakeRequest, person: Person): Answer {
    const url = new URL(r.path, 'https://api.x.com');
    const me = this.users.get(person.id.replace(/\D/g, '').padStart(4, '7')) ?? this.person(person);
    const names = url.searchParams.get('expansions')?.split(',').includes('author_id') === true;
    const most = Number(url.searchParams.get('max_results') ?? '10');
    const list = (found: FakePost[]): Answer =>
      json(
        this.#shown(
          [...found].sort((a, b) => b.at - a.at || Number(b.id) - Number(a.id)).slice(0, most),
          names,
        ),
      );
    const [, , , id = '', what = ''] = url.pathname.split('/');
    if (r.method === 'GET') {
      if (url.pathname === '/2/users/me')
        return json({ data: { id: me.id, username: me.handle, name: me.name } });
      if (what === 'tweets') return least(most, 5) ?? list(this.standing().filter((p) => p.author === id));
      if (what === 'mentions')
        return least(most, 5) ?? list(this.standing().filter((p) => p.names.includes(id)));
      if (url.pathname === '/2/tweets/search/recent') {
        const of = /^conversation_id:(\d+)$/.exec(url.searchParams.get('query') ?? '')?.[1];
        return least(most, 10) ?? list(this.standing().filter((p) => p.conversation === of));
      }
      const post = this.posts.find((p) => p.id === id && !p.gone);
      const newest = this.posts.find((p) => p.id === post?.history.at(-1)) ?? post;
      if (newest === undefined)
        return json({ errors: [problem(404, 'Not Found Error', `Could not find tweet with id: [${id}].`)] });
      const { data, ...more } = this.#shown([newest], names);
      return json({ data: (data as JsonObject[])[0] ?? {}, ...more });
    }
    if (url.pathname === '/2/media/upload') {
      if (
        Object.keys(r.body).some((k) => !['media', 'media_category', 'additional_owners'].includes(k)) ||
        typeof r.body['media'] !== 'string' ||
        r.body['media_category'] !== 'tweet_image'
      )
        return json(problem(400, 'Invalid Request', 'Invalid media upload'), 400);
      this.#ids += 1;
      return json({ data: { id: String(this.#ids) } });
    }
    if (url.pathname === '/2/media/metadata') return json({ data: { id: r.body['id'] ?? '' } });
    if (!r.scopes.includes('tweet.write'))
      return json(
        problem(403, 'Forbidden', 'missing scope', 'https://api.x.com/2/problems/oauth2-scope'),
        403,
      );
    if (r.method === 'DELETE') {
      const post = this.posts.find((p) => p.id === id && p.author === me.id);
      if (post === undefined) return json(problem(404, 'Not Found', 'no such post'), 404);
      for (const p of this.posts) if (post.history.includes(p.id)) p.gone = true;
      return json({ data: { deleted: true } });
    }
    return this.#posted(r, me);
  }

  #posted(r: FakeRequest, me: User): Answer {
    const said = r.body['text'];
    const text = typeof said === 'string' ? said : '';
    const made = (p: FakePost, status = 201): Answer => json({ data: { id: p.id, text: p.text } }, status);
    const again = this.honoursKeys
      ? this.posts.find((p) => p.key !== undefined && p.key === r.key)
      : undefined;
    if (again !== undefined) return made(again);
    const edited = (r.body['edit_options'] as JsonObject | undefined)?.['previous_post_id'];
    const answers = (r.body['reply'] as JsonObject | undefined)?.['in_reply_to_tweet_id'];
    const more = {
      ...(r.key === undefined ? {} : { key: r.key }),
      media: ((r.body['media'] as JsonObject | undefined)?.['media_ids'] as string[] | undefined) ?? [],
      madeWithAi: r.body['made_with_ai'] === true,
    };
    if (typeof edited === 'string') {
      const old = this.posts.find((p) => p.id === edited && !p.gone);
      if (old?.author !== me.id) return json(problem(403, 'Forbidden', 'You may not edit this Post.'), 403);
      if (!this.#mayEdit(old))
        return json(problem(400, 'Invalid Request', 'This Post can no longer be edited.'), 400);
      return made(Object.assign(this.edit(edited, text), more));
    }
    if (typeof answers !== 'string') return made(this.add({ by: me, text, ...more }));
    const above = this.posts.find((p) => p.id === answers && !p.gone);
    if (above === undefined) return json(problem(400, 'Invalid Request', 'no such post'), 400);
    const isCalled =
      above.author === me.id ||
      above.names.includes(me.id) ||
      this.posts.find((p) => p.id === above.quotes)?.author === me.id;
    return isCalled ? made(this.add({ by: me, text, answers, ...more })) : json(NOT_CALLED, 403);
  }
  #mayEdit(p: FakePost): boolean {
    const first = this.posts.find((x) => x.id === p.history[0]) ?? p;
    return this.#clock.now() < first.at + HALF_HOUR && p.history.length <= MOST_EDITS;
  }

  #shown(found: readonly FakePost[], names: boolean): JsonObject {
    const user = (id: string): User => this.users.get(id) ?? { id, handle: `u${id}`, name: '' };
    const data = found.map((p): JsonObject => {
      const first = this.posts.find((x) => x.id === p.history[0]) ?? p;
      const about = [
        ...(p.answers === undefined ? [] : [{ type: 'replied_to', id: p.answers }]),
        ...(p.quotes === undefined ? [] : [{ type: 'quoted', id: p.quotes }]),
      ];
      return {
        ...{ id: p.id, text: p.text, author_id: p.author, conversation_id: p.conversation },
        ...{ created_at: new Date(p.at).toISOString(), edit_history_tweet_ids: p.history },
        ...(about.length === 0 ? {} : { referenced_tweets: about }),
        ...(p.media.length > 0 ? { attachments: { media_keys: p.media } } : {}),
        entities: {
          urls: p.urls ?? [],
          mentions: p.names.map((n) => ({ id: n, username: user(n).handle, start: 0, end: 1 })),
        },
        edit_controls: {
          is_edit_eligible: this.#mayEdit(p),
          edits_remaining: Math.max(0, MOST_EDITS + 1 - p.history.length),
          editable_until: new Date(first.at + HALF_HOUR).toISOString(),
        },
      };
    });
    const people = [...new Set(found.map((p) => p.author))].map((id): JsonObject => {
      const { handle, name } = user(id);
      return { id, username: handle, name };
    });
    return {
      ...{ data, meta: { result_count: data.length } },
      ...(names && people.length > 0 ? { includes: { users: people } } : {}),
    };
  }
}
const least = (n: number, few: number): Answer | null =>
  n >= few && n <= 100 ? null : json(problem(400, 'Invalid Request', 'max_results is out of range'), 400);
