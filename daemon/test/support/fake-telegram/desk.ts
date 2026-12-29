import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ConnectionView, DraftCard, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { namedIn } from '../capture-lab.ts';
import { app } from '../connections-journey.ts';
import { PUBLIC } from '../fake-network.ts';
import { type FixtureWeb, startFixtureWeb } from '../fixture-web.ts';
import { textOf } from '../loop-lab.ts';
import { mayConnect, sameInternet } from '../mail-daemon.ts';
import { until } from '../model-lab.ts';
import type { Seen, Turn } from '../scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../whole-daemon.ts';
import { type FakeBot, FakeBotApi, type Somebody } from './bot-api.ts';

export const HOUR = 60 * 60_000;
export const SAM: Somebody = { id: 5_000_001, first_name: 'Sam', last_name: 'Acorn' };
export const LEE: Somebody = { id: 7_000_001, first_name: 'Lee', last_name: 'Moss' };
export const KIM: Somebody = { id: 7_000_002, first_name: 'Kim', last_name: 'Reed' };
export const idOf = (who: Somebody): string => String(who.id);

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const reads = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'telegram', operation, args });
export const isBrief = (seen: Seen): boolean => /^BRIEF /m.test(textOf(seen));
export const writes = (text: string): Turn => says(JSON.stringify({ text, missing: [] }));

export type Shown = DraftCard & { cardId: string; cardState: string };
export interface TelegramDesk {
  d: WholeDaemon;
  web: FixtureWeb;
  api: FakeBotApi;
  /** What the model says next. Without one it says that it is done. */
  next: Turn[];
  /** What memory finds in what the owner says next, with the option `background`. */
  kept: JsonObject[];
  /** What a model says of whether the owner ordered an act. Without it none answers. */
  order: { says: 'yes' | 'no' | null };
  phone: ReturnType<typeof app>;
}
/** The daemon as it ships, with a stand-in for the Bot API on its internet. */
export async function telegramDesk(
  t: TestContext,
  o: Omit<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'web' | 'rules'> = {},
  given?: Pick<TelegramDesk, 'web' | 'api'>,
): Promise<TelegramDesk> {
  const web = given?.web ?? (await startFixtureWeb(t));
  const api = given?.api ?? new FakeBotApi(web);
  const [next, kept]: [Turn[], JsonObject[]] = [[], []];
  const order: TelegramDesk['order'] = { says: null };
  const answers = (seen: Seen): Turn =>
    seen.model === BACKGROUND
      ? (orderIn(textOf(seen), order.says) ??
        says(JSON.stringify({ items: namedIn(textOf(seen), kept.splice(0)) })))
      : (next.shift() ?? says('Done.'));
  const d = await wholeDaemon(t, answers, { ...o, web, rules: mayConnect });
  for (const name of ['connections', 'telegram', 'outbound', 'scheduler', 'triggers'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  return { d, web, api, next, kept, order, phone: app(d.phone) };
}
/** The answer to the question whether the newest words of the owner order an act, for Lee. Null: that is not what is asked. */
function orderIn(asked: string, ordered: 'yes' | 'no' | null): Turn | null {
  const message = /id: (\S+) \(new\)/.exec(asked)?.[1];
  if (ordered === null || message === undefined || !asked.includes('<act>')) return null;
  return says(JSON.stringify({ ordered, time: 'now', is_set: false, message, receivers: [LEE.first_name] }));
}

export const quiet = (x: Pick<TelegramDesk, 'api'>, bot: FakeBot): Promise<void> =>
  until('the bot has dealt with it all', () => x.api.isQuiet(bot));

/** The owner signs whatever waits for them of this one connection. */
export async function allow({ d, phone }: Pick<TelegramDesk, 'd' | 'phone'>, id: string): Promise<void> {
  const waits = (await phone.view(id))?.pendingId;
  const { pending } = (await d.phone.call('GET', '/policy')) as unknown as {
    pending: { pendingId: string; diffDigest: string; policyVersion: number }[];
  };
  const found = pending.find((p) => p.pendingId === waits) ?? assert.fail('nothing waits for a signature');
  const { pendingId, diffDigest, policyVersion } = found;
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}

/** The owner changes something in the settings and signs it. Gives what the sheet said. */
export async function signs({ d }: Pick<TelegramDesk, 'd'>, ...items: JsonObject[]): Promise<string> {
  const asked = await d.phone.change('POST', '/policy/pending', { items });
  const { pendingId, policyVersion, diff } = asked as {
    pendingId: string;
    policyVersion: number;
    diff: string;
  };
  const authority = d.phone.own({ kind: 'policy', pendingId, policyVersion, diffDigest: sha256Hex(diff) });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
  return diff;
}

export interface Guided {
  status?: string;
  step?: { n: number };
  missing?: string;
  found?: string;
  url?: string;
}
export const look = ({ phone }: Pick<TelegramDesk, 'phone'>, id: string): Promise<Guided> => phone.check(id);

/** The guide up to the check of the token, which is pasted. Gives what that check says. */
export async function pasteToken(x: TelegramDesk, id: string, token: string): Promise<Guided> {
  for (let n = 0; n < 8 && ((await x.phone.view(id))?.step?.n ?? 4) < 4; n += 1) await x.phone.check(id);
  await x.phone.enter(id, 'token', token);
  return look(x, id);
}
/** A new connection as far as its one-use link, with what the owner signs on the way. */
export async function toLink(
  x: TelegramDesk,
  bot: FakeBot,
  space = 'personal',
): Promise<{ id: string; link: string }> {
  const { id } = await x.phone.add('telegram', space);
  const before = x.api.countOf(bot, 'getUpdates');
  assert.equal((await pasteToken(x, id, bot.token)).step?.n, 6);
  assert.equal(x.api.countOf(bot, 'getUpdates'), before, 'something was read before the owner allowed it');
  await allow(x, id);
  const { step, url = '' } = await look(x, id);
  assert.equal(step?.n, 7);
  return { id, link: url };
}
/** What the button "Start" writes to the bot after a link was opened. */
export const startOf = (link: string): string => `/start ${new URL(link).searchParams.get('start') ?? ''}`;

/** Until the guide is at its end and the connection stands. */
export async function finish(x: TelegramDesk, id: string): Promise<void> {
  let said: Guided = {};
  for (const end = performance.now() + 20_000; performance.now() < end; await wait(20)) {
    said = await look(x, id);
    if (said.status === 'ready') said = await look(x, id);
    if (said.status === 'connected') return;
  }
  assert.fail(`it never was connected: ${JSON.stringify(said)}\n${x.d.lines.slice(-8).join('')}`);
}
/** Until the list of connections shows it so. */
export async function shows(
  { phone }: Pick<TelegramDesk, 'phone'>,
  id: string,
  what: string,
  fits: (v: ConnectionView | undefined) => boolean,
): Promise<void> {
  for (const end = performance.now() + 20_000; performance.now() < end; await wait(50))
    if (fits(await phone.view(id))) return;
  assert.fail(`the list never showed ${what}: ${JSON.stringify(await phone.view(id))}`);
}
export interface Linked {
  bot: FakeBot;
  id: string;
  connection: string;
}
/** The whole guide, as the owner goes through it. */
export async function connectTelegram(x: TelegramDesk, space = 'personal', user = SAM): Promise<Linked> {
  const bot = x.api.bot();
  const { id, link } = await toLink(x, bot, space);
  x.api.toBot(bot, user, startOf(link));
  await quiet(x, bot);
  const { found, missing } = await look(x, id);
  assert.deepEqual([found, missing], [`That was ${user.first_name} ${user.last_name ?? ''}.`, undefined]);
  const connection = x.api.connect(bot, user);
  await finish(x, id);
  await quiet(x, bot);
  return { bot, id, connection };
}

/** One message to the owner, once it is kept. */
export async function hears(
  x: Pick<TelegramDesk, 'api'>,
  { bot, connection }: Linked,
  chat: Somebody,
  text: string,
  more: { at?: number; more?: JsonObject } = {},
): Promise<number> {
  const id = x.api.write(bot, { chat, connection, text, ...more });
  await quiet(x, bot);
  return id;
}
/** So much time passes, in which the bot goes on asking and nothing happens. */
export async function passes(x: TelegramDesk, { bot }: Linked, hours: number): Promise<void> {
  for (let n = 0; n < hours; n += 6) {
    x.d.later(Math.min(6, hours - n) * HOUR);
    const before = x.api.count('getUpdates');
    x.api.flush(bot);
    await until('it asks again', () => x.api.count('getUpdates') > before && x.api.isQuiet(bot));
  }
}
/** What the model is given when it uses the tool once. */
export async function given(x: TelegramDesk, operation: string, args: JsonObject): Promise<string> {
  x.next.push(reads(operation, args), says('Read.'));
  await x.d.ask(await x.d.thread(), 'Look at my Telegram.');
  assert.equal(x.next.length, 0);
  return textOf(x.d.script.seen.at(-1));
}

/** The bot drafts one message to somebody. */
export async function drafts(
  x: TelegramDesk,
  account: string,
  to: Somebody,
  text: string,
  more: JsonObject = {},
): Promise<Shown> {
  x.next.push(
    call('draft_message', {
      ...{ op: 'draft', channel: 'text', account, recipients: [{ handle: idOf(to) }], brief: 'say so' },
      ...more,
    }),
    ...[writes(text), says('It is on the card.')],
  );
  const thread = await x.d.thread();
  await x.d.ask(thread, `Tell ${to.first_name}: ${text}`);
  return cardOf(x.d, 'thread_id = ?', thread);
}
export function cardOf(d: Pick<WholeDaemon, 'rows' | 'lines'>, where: string, value: string): Shown {
  const sql = `SELECT id, state, body FROM cards WHERE kind = 'draft' AND ${where} ORDER BY id DESC LIMIT 1`;
  const [row] = d.rows(sql, value);
  assert.ok(row !== undefined, d.lines.slice(-8).join(''));
  const body = JSON.parse(String(row['body'])) as DraftCard;
  return { ...body, cardId: String(row['id']), cardState: String(row['state']) };
}
/** What the owner was told, the newest last. */
export const notices = (d: Pick<WholeDaemon, 'rows'>): { id: string; code: string; text: string }[] =>
  d.rows("SELECT id, body FROM cards WHERE kind = 'notice' ORDER BY id").flatMap((r) => {
    const { code, text } = JSON.parse(String(r['body'])) as { code: string; text: string };
    return code.startsWith('telegram_') ? [{ id: String(r['id']), code, text }] : [];
  });
export const texts = (d: Pick<WholeDaemon, 'rows'>, where = '1'): unknown[] =>
  d.rows(`SELECT text FROM telegram_messages WHERE ${where} ORDER BY seq`).map((r) => r['text']);

/** The same internet for a daemon that is a process of its own, which can be killed. Gives what it is started with. */
export async function onItsOwn({ d, web }: Pick<TelegramDesk, 'd' | 'web'>): Promise<NodeJS.ProcessEnv> {
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder);
  web.net.places.set(`${PUBLIC.a}:443`, web.port);
  await d.phone.snapshot();
  return sameInternet(web, folder);
}
