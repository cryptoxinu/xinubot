import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../../connections/oauth.ts';
import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { Got, Http } from '../../../web/http.ts';
import {
  type BotMessage,
  type Connection,
  type Me,
  type Method,
  type Update,
  connectionIn,
  meIn,
  updatesIn,
} from './methods.ts';

/** The only host that ever sees the token (rule 17). */
export const ORIGIN = 'https://api.telegram.org';
const TOKEN = /^\d{1,20}:[\w-]{30,100}$/;
const ANSWER_MS = 30_000;
/** A question for updates waits so long at the service for the first one. */
const POLL_S = 50;
const MOST_ANSWER = 16 * 1024 * 1024;
/** What the service said of its time counts for so long. */
const TIME_MS = 10 * 60_000;
/** It says it in whole seconds. */
const SECOND = 1000;
/** The service gives a bot no larger file (rule 12). */
export const MOST_FILE = 20 * 1024 * 1024;

/** The service has read the question and said no, so that nothing of it was done. */
export class BotRefused extends XinuError {
  readonly status: number;
  constructor(method: Method, status: number) {
    super('provider_error', `Telegram refused ${method} with ${status}`, { status });
    this.status = status;
  }
}
/** The same, and it wants to be left alone for so long. */
export class ToldToWait extends BotRefused {
  readonly ms: number;
  constructor(method: Method, seconds: number) {
    super(method, 429);
    this.ms = seconds * 1000;
  }
}
/** Another program asks for the updates of the same bot. */
export class TokenInUse extends ConnectionError {
  constructor() {
    super('key_rejected');
  }
}

interface Going {
  signal: AbortSignal;
  totalMs?: number;
  /** Runs when the line stands. Until it returns nothing has left, and when it throws, nothing ever does. */
  onLine?: () => void;
}

/**
 * Asks the Bot API. The token stands in the address of each question, so no address is ever put into an error or a log: what
 * is told of a question is the name of its method.
 */
export class BotClient {
  readonly #http: Pick<Http, 'ask'>;
  readonly #clock: Pick<Clock, 'now' | 'elapsed'>;
  /** What time it was at the service, and here. */
  #heard: { service: number; now: number; elapsed: number } | null = null;

  constructor(http: Pick<Http, 'ask'>, clock: Pick<Clock, 'now' | 'elapsed'>) {
    [this.#http, this.#clock] = [http, clock];
  }

  /** What time it is at the service, as its last answer says, or a new one. Null: it does not say. */
  async time(token: string, signal: AbortSignal): Promise<number | null> {
    if (this.#serviceNow() === null) await this.me(token, signal);
    return this.#serviceNow();
  }
  #serviceNow(): number | null {
    const heard = this.#heard;
    if (heard === null) return null;
    // One of them stands still while the Mac sleeps, and the other can be set by anybody.
    const passed = [this.#clock.now() - heard.now, this.#clock.elapsed() - heard.elapsed];
    if (passed.some((ms) => ms < -SECOND || ms > TIME_MS)) return null;
    return heard.service + SECOND + Math.max(0, ...passed);
  }

  async me(token: string, signal: AbortSignal): Promise<Me> {
    return meIn(await this.#call('getMe', token, {}, { signal })) ?? unreadable('getMe');
  }
  /** Whether updates go to an address on the web, which only another program can have set. It is left as it is. */
  async hasWebhook(token: string, signal: AbortSignal): Promise<boolean> {
    const info = await this.#call('getWebhookInfo', token, {}, { signal });
    const url = typeof info === 'object' && info !== null && !Array.isArray(info) ? info['url'] : undefined;
    return typeof url === 'string' && url !== '';
  }
  /** `next`: the first update that was not dealt with, which confirms those before it. Null: whatever waits. */
  async updates(
    token: string,
    o: { next: number | null; wanted: readonly string[]; signal: AbortSignal },
  ): Promise<Update[]> {
    const got = await this.#call(
      'getUpdates',
      token,
      {
        ...{ timeout: POLL_S, limit: 100, allowed_updates: [...o.wanted] },
        ...(o.next === null ? {} : { offset: o.next }),
      },
      { signal: o.signal, totalMs: POLL_S * 1000 + ANSWER_MS },
    );
    return updatesIn(got) ?? unreadable('getUpdates');
  }
  /** Null where there is no such connection any more. */
  async connection(token: string, id: string, signal: AbortSignal): Promise<Connection | null> {
    try {
      const got = await this.#call(
        'getBusinessConnection',
        token,
        { business_connection_id: id },
        { signal },
      );
      return connectionIn(got) ?? unreadable('getBusinessConnection');
    } catch (e) {
      if (e instanceof BotRefused && !(e instanceof ToldToWait)) return null;
      throw e;
    }
  }
  /** One message of plain text, for the owner of the connection. Gives its id. */
  async send(
    token: string,
    m: Pick<BotMessage, 'connectionId' | 'text'> & { chat: string },
    going: Going,
  ): Promise<string> {
    const sent = await this.#call(
      'sendMessage',
      token,
      {
        ...{ business_connection_id: m.connectionId, chat_id: Number(m.chat), text: m.text },
        link_preview_options: { is_disabled: true },
      },
      going,
    );
    const id = typeof sent === 'object' && sent !== null && !Array.isArray(sent) ? sent['message_id'] : null;
    return typeof id === 'number' ? String(id) : unreadable('sendMessage');
  }
  async leave(token: string, chat: string, signal: AbortSignal): Promise<void> {
    await this.#call('leaveChat', token, { chat_id: Number(chat) }, { signal });
  }
  async file(token: string, fileId: string, signal: AbortSignal): Promise<Buffer> {
    const found = await this.#call('getFile', token, { file_id: fileId }, { signal });
    const path =
      typeof found === 'object' && found !== null && !Array.isArray(found) ? found['file_path'] : null;
    // It is put into an address, so only the plain path that the service describes will do.
    if (typeof path !== 'string' || !/^\w[\w./-]{0,500}$/.test(path) || path.includes('..'))
      return unreadable('getFile');
    const { status, body } = await this.#http.ask({
      url: new URL(`${ORIGIN}/file/bot${token}/${path}`),
      ...{ signal, asker: { credentialId: 'telegram' }, totalMs: 4 * ANSWER_MS, maxBytes: MOST_FILE },
    });
    if (status !== 200) throw new BotRefused('getFile', status);
    return body;
  }

  async #call(method: Method, token: string, params: JsonObject, going: Going): Promise<Json> {
    // What was pasted becomes a part of an address, so anything but a token would be another question.
    if (!TOKEN.test(token)) throw new ConnectionError('key_rejected');
    const got = await this.#http.ask({
      ...{ url: new URL(`${ORIGIN}/bot${token}/${method}`), method: 'POST' },
      ...{ headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) },
      ...{ signal: going.signal, asker: { credentialId: 'telegram' } },
      ...{ totalMs: going.totalMs ?? ANSWER_MS, maxBytes: MOST_ANSWER },
      ...(going.onLine === undefined ? {} : { onLine: going.onLine }),
    });
    const result = resultIn(method, got);
    const service = Date.parse(got.headers.date ?? '');
    if (!Number.isNaN(service))
      this.#heard = { service, now: this.#clock.now(), elapsed: this.#clock.elapsed() };
    return result;
  }
}

function resultIn(method: Method, { status, body }: Got): Json {
  const said = answerIn(body);
  if (said?.['ok'] === true) return said['result'] ?? null;
  // Whoever says no in the words of the service has read the question. Anything else may have come from in between.
  if (said?.['ok'] !== false || status >= 500) throw new ConnectionError('server_unreachable');
  if (status === 401 || status === 404) throw new ConnectionError('key_rejected');
  if (status === 409) throw new TokenInUse();
  if (status === 429) {
    const about = said['parameters'];
    const asked =
      typeof about === 'object' && about !== null && !Array.isArray(about) ? about['retry_after'] : 0;
    throw new ToldToWait(method, typeof asked === 'number' && asked > 0 ? asked : 1);
  }
  throw new BotRefused(method, status);
}
function answerIn(body: Buffer): JsonObject | null {
  try {
    const v = JSON.parse(body.toString('utf8')) as Json;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
function unreadable(method: Method): never {
  throw new XinuError('provider_error', `Telegram answered ${method} in a form that nobody here can read`);
}
