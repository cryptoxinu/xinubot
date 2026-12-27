import type { SetupGuide } from '../../connections/types.ts';
import { SETUP_WORDS } from '../../policy/telegram-items.ts';
import { CONNECT_BOT, NO_GROUPS, OPEN_BOT, SECRETARY_MODE } from './words.ts';

export const TELEGRAM_BOT = 'telegram_bot';
/** Where the steps stand that the daemon itself looks at, counted from 0. */
export const TOKEN_STEP = 4;
export const SIGN_STEP = 5;
export const LINK_STEP = 6;
export const CONNECT_STEP = 7;

/**
 * Everything that the owner does once for a bot of their own (rule 13). The signature is a `check` and no `sign`, as the key
 * that is signed names the account, which a guide does not know.
 */
export const telegramGuide: SetupGuide = {
  ...{ id: TELEGRAM_BOT, name: 'A Telegram bot of your own' },
  ...{ ownedBy: 'personal_account', serves: 'one_account', minutes: 5, place: 'BotFather in Telegram' },
  steps: [
    { kind: 'open', url: 'https://t.me/BotFather', say: 'Open BotFather in Telegram and make a new bot.' },
    { kind: 'copy', value: '/mybots', say: SECRETARY_MODE },
    { kind: 'copy', value: '/setjoingroups', say: NO_GROUPS },
    { kind: 'enter', entry: 'token', secret: true, say: "Paste the bot's token." },
    { kind: 'check', run: 'own', say: 'Checking the bot.' },
    { kind: 'check', run: 'own', say: SETUP_WORDS },
    { kind: 'open', run: 'own', say: OPEN_BOT },
    { kind: 'check', run: 'own', say: CONNECT_BOT },
  ],
};
