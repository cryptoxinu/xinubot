import type { BotRecord } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { BotList } from '../gateway/ports.ts';

/** The bot that every installation begins with. It stands for the list until L11 keeps one. */
const FIRST_BOT: BotRecord = {
  ...{ slug: 'primary', name: 'primary', state: 'active', primary: true, spaces: ['work', 'personal'] },
};

/** Which bots there are, and where each of them works. */
export class Bots {
  readonly #list: () => BotList | null;

  constructor(list: () => BotList | null) {
    this.#list = list;
  }

  /** Whether a grant for this bot may come into force: it exists, is not archived, and has this space. */
  canHold(t: Tx, bot: string, space: string): boolean {
    const all = this.#list()?.list(t) ?? [FIRST_BOT];
    return all.some((b) => b.slug === bot && b.state === 'active' && b.spaces.includes(space));
  }

  /** A name without a bot takes no grant: the bot that gets it one day begins with none (L11, rule 19). */
  require(t: Tx, bot: string, space: string): void {
    if (!this.canHold(t, bot, space)) throw new XinuError('not_found', 'no such bot works in this space');
  }
}
