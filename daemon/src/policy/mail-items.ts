/** What the owner has signed of one mail account. Both are items of the kind `thing_setting`: `true`, or not there. */
export const MAIL_KEYS = 'mail:';
/** `sends`: mail may leave from it. `starts_work`: a new mail in it may start the work of an automation. */
export type MailSwitch = 'sends' | 'starts_work';
export const mailKey = (account: string, of: MailSwitch): string => `${MAIL_KEYS}${account}:${of}`;
/** Whose own mailbox this is, as an `OwnMailbox`, or not there while it is the owner's. */
export const mailboxKey = (account: string): string => `${MAIL_KEYS}${account}:of_bot`;
/** The account that such a key is about. Null: it is none of these keys. */
export const mailboxIn = (key: string): string | null =>
  /^mail:(acc_[0-9A-Z]{26}):of_bot$/.exec(key)?.[1] ?? null;
/** The own mailbox of a bot. `from`: the addresses of which the owner has said that nobody but them writes from there. */
export interface OwnMailbox {
  bot: string;
  from: string[];
}
const MOST_FROM = 10;
const ADDRESS = /^[^\s@"<>(),;:]{1,64}@[^\s@"<>(),;:]{1,255}$/;
/** Null: this is no such value. */
export function mailboxOf(value: unknown): OwnMailbox | null {
  if (typeof value !== 'object' || value === null || Object.keys(value).sort().join() !== 'bot,from')
    return null;
  const { bot, from } = value as { bot: unknown; from: unknown };
  if (typeof bot !== 'string' || bot === '' || !Array.isArray(from) || from.length > MOST_FROM) return null;
  const all = from.filter((x): x is string => typeof x === 'string' && ADDRESS.test(x));
  return all.length === from.length && new Set(all).size === all.length ? { bot, from: all } : null;
}
/** What such a key switches. Null: it is none of these keys. */
export function mailSwitchIn(key: string): { account: string; of: MailSwitch } | null {
  const [, account, of] = /^mail:(acc_[0-9A-Z]{26}):(sends|starts_work)$/.exec(key) ?? [];
  return account === undefined || of === undefined ? null : { account, of: of as MailSwitch };
}
