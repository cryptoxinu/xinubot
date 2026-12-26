/** What the owner has signed of one mail account. Both are items of the kind `thing_setting`: `true`, or not there. */
export const MAIL_KEYS = 'mail:';
/** `sends`: mail may leave from it. `starts_work`: a new mail in it may start the work of an automation. */
export type MailSwitch = 'sends' | 'starts_work';
export const mailKey = (account: string, of: MailSwitch): string => `${MAIL_KEYS}${account}:${of}`;
/** What such a key switches. Null: it is none of these keys. */
export function mailSwitchIn(key: string): { account: string; of: MailSwitch } | null {
  const [, account, of] = /^mail:(acc_[0-9A-Z]{26}):(sends|starts_work)$/.exec(key) ?? [];
  return account === undefined || of === undefined ? null : { account, of: of as MailSwitch };
}
