// What the owner reads of this connection, in the words of the brief (L37).

export const SHEET =
  "Needs setup once, about 5 minutes. Xinu Bot will see new messages in the private chats you choose in Telegram, from now on. It cannot see older messages or groups. It keeps their text for 90 days so it can search them. If Xinu Bot is off or paused for over a day, a message you delete in that time stays until then. What a task needs goes to this space's model providers, never to one that trains on it or may. It asks you before every message it sends.";
export const SECRETARY_MODE = 'Turn on Secretary Mode for the bot.';
export const NO_GROUPS = 'Turn off joining groups for the bot.';
export const OPEN_BOT = 'Open your bot from your own Telegram and press Start. The link works once.';
export const NOT_STARTED = 'Nobody has pressed Start yet.';
export const CONNECT_BOT =
  'In Telegram open Settings, Chat Automation. Add your bot, choose the chats, and allow only replying.';
export const FROM_NOW_ON = 'Messages from now on are read.';
export const TOO_MANY_RIGHTS =
  'Telegram gave the bot more rights than Xinu Bot needs. Leave only replying switched on.';
export const SOMEONE_ELSE = 'Someone else tried to connect your bot. Xinu Bot ignored them.';
export const IN_USE = "Another program is using this bot's token. Make a new token and paste it.";
export const UNKNOWN_TOKEN =
  'Telegram does not know this token. Copy it once more from BotFather and paste it.';
export const TAKEN = 'This bot serves another connection already. Make a new bot and paste its token.';
export const SIGN_FIRST = 'Allow this first. Nothing is read before that.';
export const ENDED = 'The bot was disconnected in Telegram. Connect it again there to carry on.';
export const CHANGED =
  'What your bot may see in Telegram has changed. Older messages are set aside until each chat writes again.';
export const KEEP_OLDER = 'Keep older messages';
export const REMOVE_BY =
  'in Telegram open Settings, Chat Automation, and remove the bot. Then revoke its token in BotFather.';

export const thatWas = (name: string): string => `That was ${name}.`;
export const wasAnother = (b: string, a: string): string =>
  `That was ${b}. This connection is ${a}, and it stays as it is. ${b} needs a bot of its own.`;
export const wasOffline = (hours: number): string =>
  `Xinu Bot was offline for ${hours} hours. Telegram keeps new messages for a bot for one day, so some are missing. Older messages are set aside until each chat writes again. Open Telegram to see what arrived.`;
export const leftGroup = (title: string): string => `Your bot was added to ${title}. Xinu Bot left it.`;
export const toldToWait = (minutes: number): string =>
  `Telegram asked Xinu Bot to wait ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Nothing is lost.`;
