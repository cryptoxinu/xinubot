import type { JsonObject } from '@xinu/proto';
import { findRow, stateOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { signedItem } from '../../policy/signed-items.ts';
import { SETUP_VERSION, setupKey } from '../../policy/telegram-items.ts';
import { REPLY } from './bot/methods.ts';

export const TELEGRAM = 'telegram';
export const KEEP_DAYS = 90;

/** `accounts.config` of a connected bot, beside `connection`. It holds no secret. */
export interface BotConfig {
  backend: 'bot';
  botId: string;
  botUsername: string;
  /** The one person whose connection counts. */
  userId: string;
  displayName: string;
  /** Empty while the owner has the bot disconnected in Telegram. */
  connectionId: string;
  rights: string[];
  /** 0: no text is kept once a message has started what waited for it. */
  keepDays: number;
}
/** What a row begins with. */
export const newConfig = (): JsonObject => ({ backend: 'bot', rights: [], keepDays: KEEP_DAYS });

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Null for one that was never connected. */
export function botOf(a: Account): BotConfig | null {
  const c = a.config;
  const [botId, userId] = [text(c['botId']), text(c['userId'])];
  if (c['backend'] !== 'bot' || botId === '' || userId === '') return null;
  return {
    ...{ backend: 'bot', botId, userId, botUsername: text(c['botUsername']) },
    ...{ displayName: text(c['displayName']), connectionId: text(c['connectionId']) },
    rights: Array.isArray(c['rights']) ? c['rights'].filter((r) => typeof r === 'string') : [],
    keepDays: typeof c['keepDays'] === 'number' ? c['keepDays'] : KEEP_DAYS,
  };
}
export const hasTooManyRights = (rights: readonly string[]): boolean => rights.some((r) => r !== REPLY);

export function tokenOf(c: Credentials): string {
  const token = c.entry('token');
  if (token === undefined || token === '') throw new ConnectionError('key_missing');
  return token;
}

/** The account of a call. One of another space is not there, which is all that is told of it. */
export function telegramRow(r: Reader, id: string, space?: string): Account {
  const a = findRow(r, id);
  if (a?.kind !== TELEGRAM || a.state === 'removing' || (space !== undefined && a.space !== space))
    throw new XinuError('not_found', 'there is no such Telegram account');
  return a;
}
/** Tools, triggers and sends stop while the owner has it paused or has something to put right (rule 16). */
export function mustWork(a: Account): void {
  if (a.paused) throw new XinuError('paused', 'the owner has paused this account');
  if (a.state !== 'ok')
    throw new XinuError('needs_sign_in', 'this account waits for the owner', {
      ...{ accountId: a.id, reason: stateOf(a).reason ?? 'setup_incomplete' },
    });
}
/** Whether the owner has signed the words of today (rule 24). Without it nothing is fetched, sent or left. */
export const isSigned = (r: Reader, account: string): boolean =>
  signedItem(r, 'thing_setting', setupKey(account)) === SETUP_VERSION;
