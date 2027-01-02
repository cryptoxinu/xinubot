import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import type { ConnectionReason, Credentials } from '../../connections/types.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { type Got, type Http, retryAfter } from '../../web/http.ts';
import {
  ApiReader,
  type Provider,
  type Query,
  isObject,
  jsonOf,
  pageIn,
  textIn,
} from '../shared/api-reader.ts';
import { RecentLook } from '../shared/recent-look.ts';

// Slack's Web API, by its own addresses and without a client library. It answers a refusal with 200 and `ok: false`, so
// what an answer means is read here, and each method has a limit of its own in each workspace.

/** The least that Slack allows of each method in a minute: its tiers 2, 3 and 4. */
const PER_MINUTE = {
  'auth.test': 100,
  'users.conversations': 50,
  'conversations.info': 50,
  'conversations.members': 100,
  'conversations.history': 50,
  'conversations.replies': 50,
  'users.info': 100,
  'users.list': 20,
  'search.messages': 20,
} as const;
export type ReadMethod = keyof typeof PER_MINUTE;
export type PostMethod = 'chat.postMessage' | 'chat.delete' | 'reactions.add';
const POSTS_PER_MINUTE: Readonly<Record<PostMethod, number>> = {
  'chat.postMessage': 60,
  'chat.delete': 50,
  'reactions.add': 50,
};

const MINUTE_MS = 60_000;
const ANSWER_MS = 30_000;
const MOST_BYTES = 8 * 1024 * 1024;
const AGAIN_MS = [1000, 3000, 8000];
/** Whoever waits for an answer is told that Slack is busy rather than kept longer than this. */
const LONGEST_WAIT_MS = 20_000;
/** Slack named no time. */
const USUAL_REST_MS = 30_000;
const PAGE = 200;

const HOLDS = { service: 'Slack', thing: 'conversation or message', asker: 'slack' } as const;
const PROVIDER: Provider = {
  origin: 'https://slack.com',
  headers: {},
  codesIn: (body: Json) => (isObject(body) ? [textIn(body, 'error')] : []),
  meaning: () => null,
};

const REASONS: Readonly<Record<string, ConnectionReason>> = {
  ...{ invalid_auth: 'expired', not_authed: 'expired', token_expired: 'expired' },
  ...{ token_revoked: 'revoked', account_inactive: 'revoked' },
  ...{ missing_scope: 'more_access_needed', no_permission: 'more_access_needed' },
  ...{ app_not_approved: 'admin_must_approve', org_login_required: 'admin_must_approve' },
};
const NOT_THERE: ReadonlySet<string> = new Set([
  ...['thread_not_found', 'message_not_found'],
  ...['user_not_found', 'user_not_visible', 'users_not_found'],
]);
/** Slack's own trouble. Of a post nobody knows then whether it stands there. */
const BROKE: ReadonlySet<string> = new Set([
  ...['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'],
]);
const BUSY: ReadonlySet<string> = new Set(['ratelimited', 'rate_limited']);

/** Slack said no, by a name of its own. Nothing else of its answer is kept. */
export class SlackRefused extends XinuError {
  readonly error: string;
  constructor(error: string) {
    const name = /^[a-z_]{1,60}$/.test(error) ? error : 'unknown_error';
    super(...wordsFor(name), { reason: name });
    this.error = name;
  }
}
function wordsFor(error: string): ['provider_error' | 'too_large' | 'policy_blocked', string] {
  if (error === 'channel_is_limited_access' || error === 'access_denied')
    return ['policy_blocked', 'Slack limits access to this conversation'];
  if (error === 'is_archived') return ['policy_blocked', 'this conversation is archived in Slack'];
  if (error === 'cant_delete_message' || error === 'compliance_exports_prevent_deletion')
    return ['policy_blocked', 'Slack does not allow this message to be taken back any more'];
  if (error.startsWith('restricted_action'))
    return ['policy_blocked', 'this workspace does not let the owner post there'];
  if (error === 'msg_too_long' || error === 'text_too_long')
    return ['too_large', 'Slack takes no message as long as this'];
  return ['provider_error', `Slack refused this: ${error}`];
}
/** Slack wants to be left alone for longer than anybody here waits. */
export class SlackBusy extends XinuError {
  readonly restMs: number;
  constructor(restMs: number) {
    super('provider_error', 'Slack takes no more questions of this kind for now. Try again in a minute', {
      reason: 'rate_limited',
    });
    this.restMs = restMs;
  }
}

/** A reply lookup can lose the room itself, even after membership was confirmed. */
export class SlackRoomGone extends XinuError {
  constructor() {
    super('not_found', 'there is no such conversation in this account');
  }
}

/** What Slack's word for a refusal means here. */
function meaningOf(error: string): Error {
  const reason = REASONS[error];
  if (reason !== undefined) return new ConnectionError(reason);
  if (error === 'not_in_channel' || error === 'channel_not_found') return new SlackRoomGone();
  if (NOT_THERE.has(error))
    return new XinuError('not_found', `there is no such ${HOLDS.thing} in this account`);
  return new SlackRefused(error);
}
/** Whether what was thrown by a post proves that nothing of it stands in Slack. */
export const isRefusal = (e: unknown): boolean =>
  e instanceof EffectNotApplied ||
  e instanceof ConnectionError ||
  e instanceof SlackRefused ||
  e instanceof SlackBusy ||
  (e instanceof XinuError && e.code === 'not_found');

/** How often each method was asked in each workspace, and until when Slack wants no more of it. */
class Pace {
  readonly #slots = new Map<string, number[]>();
  readonly #rest = new Map<string, number>();

  /** Takes the next free place, and says in how many milliseconds it is. Null: later than `most`, and none was taken. */
  take(key: string, limit: number, now: number, most: number): number | null {
    const slots = (this.#slots.get(key) ?? []).filter((at) => at > now - MINUTE_MS);
    const before = slots.at(-limit);
    const free = before === undefined ? now : before + MINUTE_MS;
    const at = Math.max(now, free, this.#rest.get(key) ?? 0);
    this.#slots.set(key, slots);
    if (at - now > most) return null;
    slots.push(at);
    return at - now;
  }
  rest(key: string, until: number): void {
    this.#rest.set(key, Math.max(until, this.#rest.get(key) ?? 0));
  }
  restOf(key: string, now: number): number {
    return Math.max(0, (this.#rest.get(key) ?? 0) - now);
  }
}

export interface ReadOptions {
  /** So long this question may wait for its turn. */
  mostWaitMs?: number;
  /** Called just before each attempt goes out, after pacing and token renewal. */
  onLine?: () => void;
}

export interface PageOptions extends ReadOptions {
  onPage?: (items: readonly JsonObject[]) => void;
}

/** Every request to Slack. A read may be asked again; a post is asked once, whatever becomes of it. */
export class SlackApi extends ApiReader {
  readonly #pace = new Pace();

  constructor(o: { http: Pick<Http, 'ask'>; clock: Clock }) {
    super({ ...o, provider: PROVIDER }, HOLDS);
  }

  /** `account`: whose workspace it is, as each has its own limits. */
  async read(
    c: Credentials,
    account: string,
    method: ReadMethod,
    query: Query = {},
    o: ReadOptions = {},
  ): Promise<JsonObject> {
    const [key, most] = [`${account}/${method}`, o.mostWaitMs ?? LONGEST_WAIT_MS];
    const signal = c.signal ?? new AbortController().signal;
    for (let n = 0; ; n += 1) {
      await this.#turn(key, PER_MINUTE[method], most, signal);
      const wait = c instanceof RecentLook ? undefined : AGAIN_MS[n];
      let got: Got;
      try {
        const url = this.address(`/api/${method}`, query);
        got = await this.#ask(c, 'GET', url, signal, o);
      } catch (e) {
        const mayPass = e instanceof XinuError && (e.code === 'timeout' || e.code === 'tool_failed');
        if (!mayPass || signal.aborted) throw e;
        if (wait === undefined) throw new ConnectionError('server_unreachable');
        await this.pause(wait, signal);
        continue;
      }
      const said = this.#said(got);
      if (said.ok) return said.body;
      if (said.busy) {
        const rest = this.#rests(key, got);
        if (wait === undefined || rest > most) throw new SlackBusy(rest);
        continue;
      }
      if (!said.broke) throw meaningOf(said.error);
      if (wait === undefined) throw new ConnectionError('server_unreachable');
      await this.pause(wait, signal);
    }
  }

  /**
   * Asks for one change, exactly once. What is thrown for which `isRefusal` holds has changed nothing. Of anything else
   * nobody knows, and it is never asked again.
   */
  async post(
    c: Credentials,
    account: string,
    method: PostMethod,
    body: JsonObject,
    mayGo: () => void = () => undefined,
  ): Promise<JsonObject> {
    const key = `${account}/${method}`;
    const now = this.clock.now();
    if (this.#pace.take(key, POSTS_PER_MINUTE[method], now, 0) === null)
      throw new SlackBusy(Math.max(1000, this.#pace.restOf(key, now)));
    const sent = { any: false };
    let got: Got;
    try {
      const url = this.address(`/api/${method}`, {});
      const signal = c.signal ?? new AbortController().signal;
      got = await this.#ask(c, 'POST', url, signal, {
        body,
        onLine() {
          mayGo();
          sent.any = true;
        },
      });
    } catch (e) {
      if (sent.any || isRefusal(e)) throw e;
      throw Object.assign(new EffectNotApplied('Slack was not reached'), { cause: e });
    }
    const said = this.#said(got);
    if (said.ok) return said.body;
    if (said.busy) throw new SlackBusy(this.#rests(key, got));
    if (said.broke) throw new XinuError('provider_error', 'Slack broke off', { status: got.status });
    throw meaningOf(said.error);
  }

  /** Every page of a list, up to `most` records. `isWhole`: false when there are more, or one could not be read. */
  async all(
    c: Credentials,
    account: string,
    method: ReadMethod,
    list: string,
    query: Query,
    o: PageOptions & { most: number },
  ): Promise<{ items: JsonObject[]; isWhole: boolean }> {
    const items: JsonObject[] = [];
    let cursor = '';
    for (;;) {
      const params = { limit: PAGE, ...query, ...(cursor === '' ? {} : { cursor }) };
      const page = await this.read(c, account, method, params, o);
      const got = pageIn(page, list);
      o.onPage?.(got.items);
      items.push(...got.items);
      if (!got.isWhole) return { items, isWhole: false };
      const next = cursorIn(page);
      if (next === null) return { items, isWhole: false };
      if (next === '') {
        // Omissions can end signed access. Slack must not still be reporting another page.
        const more = page['has_more'];
        return { items, isWhole: method !== 'users.conversations' || more === undefined || more === false };
      }
      // A cursor that comes back would go round for ever.
      if (next === cursor || items.length >= o.most) return { items, isWhole: false };
      cursor = next;
    }
  }

  async #turn(key: string, limit: number, most: number, signal: AbortSignal): Promise<void> {
    const now = this.clock.now();
    const wait = this.#pace.take(key, limit, now, most);
    if (wait === null) throw new SlackBusy(Math.max(MINUTE_MS, this.#pace.restOf(key, now)));
    if (wait > 0) await this.pause(wait, signal);
  }
  #rests(key: string, got: Got): number {
    const now = this.clock.now();
    const rest = Math.max(1000, retryAfter(got.headers, now) ?? USUAL_REST_MS);
    this.#pace.rest(key, now + rest);
    return rest;
  }
  async #ask(
    c: Credentials,
    method: 'GET' | 'POST',
    url: URL,
    signal: AbortSignal,
    o: { body?: JsonObject; onLine?: () => void } = {},
  ): Promise<Got> {
    const token = await c.token();
    return this.http.ask({
      ...{
        url,
        method,
        signal,
        asker: { credentialId: HOLDS.asker },
        totalMs: ANSWER_MS,
        maxBytes: MOST_BYTES,
      },
      headers: {
        ...{ accept: 'application/json', authorization: `Bearer ${token}` },
        ...(o.body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
      },
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      ...(o.onLine === undefined ? {} : { onLine: o.onLine }),
    });
  }
  #said(got: Got): Said {
    if (got.status === 429) return { ok: false, busy: true, broke: false, error: 'ratelimited' };
    const body = jsonOf(got.body);
    const error = isObject(body) ? textIn(body, 'error') : '';
    if (got.status >= 500 || got.status === 408 || !isObject(body))
      return { ok: false, busy: false, broke: true, error };
    if (got.status === 200 && body['ok'] === true) return { ok: true, body };
    return { ok: false, busy: BUSY.has(error), broke: BROKE.has(error), error };
  }
}
type Said = { ok: true; body: JsonObject } | { ok: false; busy: boolean; broke: boolean; error: string };

/** An absent or empty cursor ends the list. A malformed one leaves the next page unknown. */
export function cursorIn(page: JsonObject): string | null {
  const meta = page['response_metadata'];
  if (meta === undefined) return '';
  if (!isObject(meta)) return null;
  const next = meta['next_cursor'];
  if (next === undefined) return '';
  return typeof next === 'string' ? next : null;
}
