/** What the owner has signed of one Telegram bot: an item of the kind `thing_setting`, the version of its words. */
export const TELEGRAM_KEYS = 'telegram.';
/** Raised whenever `SETUP_WORDS` says something else. What was signed before counts no more then. */
export const SETUP_VERSION = 1;
export const SETUP_WORDS =
  "Xinu Bot may read the chats you choose, keep their text for 90 days, send what a task needs to this space's model providers, and take the bot out of any group someone adds it to.";
export const setupKey = (account: string): string => `${TELEGRAM_KEYS}${account}.setup`;
/** The account that such a key is about. Null: it is none of these keys. */
export const setupIn = (key: string): string | null =>
  /^telegram\.(acc_[0-9A-Z]{26})\.setup$/.exec(key)?.[1] ?? null;
