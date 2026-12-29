import type { Json, JsonObject } from '@xinu/proto';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';
import { fake } from '../temp-store.ts';

export interface Somebody {
  id: number;
  first_name: string;
  last_name?: string;
}
/** One question, without the token that stands in its address. */
export interface Question {
  /** Whose token it was, if it is one that is known. */
  bot?: number;
  method: string;
  params: JsonObject;
}
export interface FakeBot {
  token: string;
  id: number;
  username: string;
  mayBeConnected: boolean;
  mayJoinGroups: boolean;
  webhook: string;
  connections: Map<string, JsonObject>;
}
interface Line {
  /** What waits at the service until a question with a later number confirms it. */
  waits: ({ update_id: number } & JsonObject)[];
  /** The question that is open, as with a long poll. */
  held: { wanted: string[]; answer: (a: Answer) => void } | null;
}

const json = (v: JsonObject, status = 200): Answer => ({
  ...{ status, type: 'application/json', body: JSON.stringify(v) },
});
const ok = (result: Json): Answer => json({ ok: true, result });
export const refuses = (code: number, description: string, parameters: JsonObject = {}): Answer =>
  json({ ok: false, error_code: code, description, parameters }, code);

/** The Bot API as its documentation describes it, on the internet of a test. It keeps every question that it was asked. */
export class FakeBotApi {
  readonly asked: Question[] = [];
  /** The messages that the service took, whatever it answered. */
  readonly taken: JsonObject[] = [];
  /** Answers in the place of the usual ones, for the next questions of a method. A message is taken all the same. */
  readonly thenSays = new Map<string, Answer[]>();
  /** The same, and nothing was taken. */
  readonly thenRefuses = new Map<string, Answer[]>();
  /** Runs when a question comes, before it is answered. */
  onAsked: (q: Question) => void = () => undefined;
  readonly files = new Map<string, Buffer>();
  /** Nobody gets an answer of it. */
  isDown = false;
  /** So far the clock of the service is ahead of the one here. */
  ahead = 0;
  /** Its answers do not say when they were given. */
  saysNoTime = false;
  #held: { method: string; go: Promise<void>; letGo: () => void } | null = null;
  readonly #bots = new Map<string, FakeBot>();
  readonly #lines = new Map<string, Line>();
  #update = 900;
  #message = 100;

  constructor(web: FixtureWeb) {
    web.set('api.telegram.org/*', async (_n, asked) => {
      const answer = await this.#answer(asked);
      if (this.#held !== null && asked.path.endsWith(`/${this.#held.method}`)) await this.#held.go;
      if (this.ahead === 0 && !this.saysNoTime) return answer;
      const date = this.saysNoTime ? 'unknown' : new Date(Date.now() + this.ahead).toUTCString();
      return { ...answer, headers: { ...answer.headers, date } };
    });
  }

  /** A bot as BotFather makes one, with all three settings of the guide in place. */
  bot(o: Partial<Omit<FakeBot, 'token' | 'connections'>> = {}): FakeBot {
    const id = o.id ?? 6_000_001 + this.#bots.size;
    const made: FakeBot = {
      ...{ id, token: `${id}:${fake('', 35, id % 97)}`, username: `sams_helper_${id}_bot` },
      ...{ mayBeConnected: true, mayJoinGroups: false, webhook: '', connections: new Map(), ...o },
    };
    this.#bots.set(made.token, made);
    return made;
  }
  /** Its owner has made a new token in BotFather, and the one of before is worth nothing. */
  renew(bot: FakeBot): void {
    this.#bots.delete(bot.token);
    const line = this.#lineOf(bot);
    this.#lines.delete(bot.token);
    bot.token = `${bot.id}:${fake('', 35, (bot.id + 13) % 97)}`;
    this.#bots.set(bot.token, bot);
    this.#lines.set(bot.token, { waits: line.waits, held: null });
    line.held?.answer(refuses(401, 'Unauthorized'));
  }

  count(method: string): number {
    return this.asked.filter((q) => q.method === method).length;
  }
  countOf(bot: FakeBot, method: string): number {
    return this.asked.filter((q) => q.method === method && q.bot === bot.id).length;
  }
  /** Answers to this method wait until `letGo`. */
  holds(method: string): void {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#held = { method, go: promise, letGo: () => resolve(undefined) };
  }
  letGo(): void {
    this.#held?.letGo();
    this.#held = null;
  }
  /** All that was pushed is dealt with, and the next question is open. */
  isQuiet(bot: FakeBot): boolean {
    const { waits, held } = this.#lineOf(bot);
    return held !== null && waits.length === 0;
  }
  /** Something happened: the open question is answered with it, or it waits for the next one. Gives its number. */
  push(bot: FakeBot, what: JsonObject): number {
    const update_id = this.#update++;
    this.#lineOf(bot).waits.push({ ...what, update_id });
    this.#give(bot);
    return update_id;
  }
  /** The time of the open question is up, and nothing has happened. */
  flush(bot: FakeBot): void {
    this.#end(bot, ok([]));
  }
  /** The service has dropped whatever nobody has fetched. */
  forget(bot: FakeBot): void {
    this.#lineOf(bot).waits.length = 0;
  }
  /** Another program asks with the same token. */
  conflict(bot: FakeBot): void {
    this.#end(bot, refuses(409, 'Conflict: terminated by other getUpdates request'));
  }

  // -- What people do in their own Telegram

  connect(
    bot: FakeBot,
    user: Somebody,
    o: { id?: string; rights?: string[]; isEnabled?: boolean } = {},
  ): string {
    const { id = `con-${user.id}`, rights = ['can_reply'], isEnabled = true } = o;
    const connection: JsonObject = {
      ...{ id, user: { ...user, is_bot: false }, user_chat_id: user.id, date: seconds() },
      ...{ is_enabled: isEnabled, rights: Object.fromEntries(rights.map((r) => [r, true])) },
    };
    bot.connections.set(id, connection);
    this.push(bot, { business_connection: connection });
    return id;
  }
  /** Written to the bot itself, as with the button "Start". */
  toBot(bot: FakeBot, from: Somebody, text: string): void {
    const chat = { ...from, type: 'private' };
    this.push(bot, {
      message: { message_id: this.#message++, date: seconds(), chat, from: { ...from, is_bot: false }, text },
    });
  }
  /** One message in a private chat of whoever has connected the bot. Gives its number. */
  write(
    bot: FakeBot,
    m: { chat: Somebody; from?: Somebody; connection: string; text?: string; at?: number } & {
      more?: JsonObject;
      id?: number;
    },
  ): number {
    const id = m.id ?? this.#message++;
    this.push(bot, { business_message: messageOf(id, m) });
    return id;
  }
  edit(bot: FakeBot, id: number, m: { chat: Somebody; connection: string; text: string; at?: number }): void {
    this.push(bot, { edited_business_message: { ...messageOf(id, m), edit_date: seconds(m.at) } });
  }
  delete(bot: FakeBot, connection: string, chat: Somebody, ...ids: number[]): number {
    return this.push(bot, {
      deleted_business_messages: {
        ...{ business_connection_id: connection, chat: { ...chat, type: 'private' }, message_ids: ids },
      },
    });
  }
  /** Somebody adds the bot to a group. */
  add(bot: FakeBot, chat: { id: number; title: string }, status = 'member'): void {
    this.push(bot, {
      my_chat_member: {
        ...{ chat: { ...chat, type: 'supergroup' }, date: seconds(), from: { id: 1, first_name: 'x' } },
        ...{ old_chat_member: { status: 'left' }, new_chat_member: { status } },
      },
    });
  }

  // -- The service

  #lineOf(bot: FakeBot): Line {
    const known = this.#lines.get(bot.token) ?? { waits: [], held: null };
    this.#lines.set(bot.token, known);
    return known;
  }
  #end(bot: FakeBot, a: Answer): void {
    const line = this.#lineOf(bot);
    const { held } = line;
    line.held = null;
    held?.answer(a);
  }
  #give(bot: FakeBot): void {
    const line = this.#lineOf(bot);
    if (line.held === null) return;
    const { wanted } = line.held;
    // What was not asked for is dropped by the service, and never comes later.
    line.waits = line.waits.filter((u) => Object.keys(u).some((k) => wanted.includes(k)));
    if (line.waits.length > 0) this.#end(bot, ok(line.waits.slice(0, 100)));
  }

  #answer({ path, body, method: verb }: Asked): Answer | Promise<Answer> {
    const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(path);
    if (file !== null) {
      const data = this.#bots.has(file[1] ?? '') ? this.files.get(file[2] ?? '') : undefined;
      this.asked.push({ method: 'file', params: { path: file[2] ?? '' } });
      return data === undefined
        ? refuses(404, 'Not Found')
        : { type: 'application/octet-stream', body: data };
    }
    const [, token = '', method = ''] = /^\/bot([^/]+)\/(\w+)$/.exec(path) ?? [];
    const bot = this.#bots.get(token);
    const params = (body === '' ? {} : JSON.parse(body)) as JsonObject;
    this.asked.push({ ...(bot === undefined ? {} : { bot: bot.id }), method, params });
    if (this.isDown) return { status: 502, type: 'text/html', body: 'Bad Gateway' };
    this.onAsked({ method, params });
    if (bot === undefined) return refuses(401, 'Unauthorized');
    if (verb !== 'POST') return refuses(405, 'Method Not Allowed');
    const refused = this.thenRefuses.get(method)?.shift();
    if (refused !== undefined) return refused;
    const usual = this.#usual(bot, method, params);
    return this.thenSays.get(method)?.shift() ?? usual;
  }
  #usual(bot: FakeBot, method: string, params: JsonObject): Answer | Promise<Answer> {
    switch (method) {
      case 'getMe':
        return ok({
          ...{ id: bot.id, is_bot: true, first_name: 'Helper', username: bot.username },
          ...{ can_connect_to_business: bot.mayBeConnected, can_join_groups: bot.mayJoinGroups },
        });
      case 'getWebhookInfo':
        return ok({ url: bot.webhook, pending_update_count: 0 });
      case 'getBusinessConnection': {
        const found = bot.connections.get(textIn(params, 'business_connection_id'));
        return found === undefined ? refuses(400, 'Bad Request: connection not found') : ok(found);
      }
      case 'getUpdates':
        return this.#updates(bot, params);
      case 'sendMessage': {
        const connection = bot.connections.get(textIn(params, 'business_connection_id'));
        if (connection?.['is_enabled'] !== true) return refuses(400, 'Bad Request: connection is off');
        this.taken.push(params);
        return ok({ message_id: this.#message++, date: seconds(), text: params['text'] ?? '' });
      }
      case 'getFile':
        return ok({ file_id: params['file_id'] ?? '', file_path: `documents/${textIn(params, 'file_id')}` });
      case 'leaveChat':
        return ok(true);
      default:
        return refuses(404, 'Not Found: method not found');
    }
  }
  #updates(bot: FakeBot, params: JsonObject): Promise<Answer> {
    // The newest question ends the one before.
    this.conflict(bot);
    const line = this.#lineOf(bot);
    const { offset } = params;
    if (typeof offset === 'number') line.waits = line.waits.filter((u) => u.update_id >= offset);
    const wanted = Array.isArray(params['allowed_updates']) ? params['allowed_updates'].map(String) : [];
    return new Promise((answer) => {
      line.held = { wanted, answer };
      this.#give(bot);
    });
  }
}

const textIn = (params: JsonObject, name: string): string => {
  const v = params[name];
  return typeof v === 'string' ? v : '';
};
const seconds = (at = Date.now()): number => Math.floor(at / 1000);
const messageOf = (
  id: number,
  m: { chat: Somebody; from?: Somebody; connection: string; text?: string; at?: number; more?: JsonObject },
): JsonObject => ({
  ...{ message_id: id, business_connection_id: m.connection, date: seconds(m.at) },
  ...{ chat: { ...m.chat, type: 'private' }, from: { ...(m.from ?? m.chat), is_bot: false } },
  ...(m.text === undefined ? {} : { text: m.text }),
  ...m.more,
});
