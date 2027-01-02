/** What the owner has signed of one Slack workspace. All are items of the kind `thing_setting`. */
export const SLACK_KEYS = 'slack:';
/**
 * `starts_work`: a new message there may start the work of an automation: `true`, or not there. Of one conversation: `none`
 * closes it to the bots, `write` lets them post there after a yes, and without either it is read.
 */
export type SlackItem =
  { account: string; of: 'starts_work' } | { account: string; of: 'conversation'; conversation: string };

export const slackKey = (account: string): string => `${SLACK_KEYS}${account}`;
export const slackStartsKey = (account: string): string => `${slackKey(account)}:starts_work`;
export const slackConversationKey = (account: string, conversation: string): string =>
  `${slackKey(account)}:conversation:${conversation}`;

/** What such a key speaks of. Null: it is none of these keys. */
export function slackItemIn(key: string): SlackItem | null {
  const [, account, conversation] =
    /^slack:(acc_[0-9A-Z]{26}):(?:starts_work|conversation:([CDG][A-Z0-9]{1,30}))$/.exec(key) ?? [];
  if (account === undefined) return null;
  return conversation === undefined
    ? { account, of: 'starts_work' }
    : { account, of: 'conversation', conversation };
}
