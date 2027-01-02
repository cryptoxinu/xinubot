import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { BotList } from '../gateway/ports.ts';
import type { Tx } from '../store/index.ts';

/** Which bots there are, and where each of them works. */
export class Bots {
  readonly #list: () => BotList | null;

  constructor(list: () => BotList | null) {
    this.#list = list;
  }

  nameOf(r: Reader, bot: string): string | null {
    return (
      this.#list()
        ?.list(r)
        .find((b) => b.slug === bot)?.name ?? null
    );
  }

  /** Whether a grant for this bot may come into force: it exists, is not archived, and has this space. */
  canHold(t: Tx, bot: string, space: string): boolean {
    const all = this.#list()?.list(t) ?? [];
    return all.some((b) => b.slug === bot && b.state === 'active' && b.spaces.includes(space));
  }

  /** The bots that are at work. */
  active(t: Tx): string[] {
    return (this.#list()?.list(t) ?? []).flatMap((b) => (b.state === 'active' ? [b.slug] : []));
  }
  isThere(t: Tx, bot: string): boolean {
    return this.active(t).includes(bot);
  }

  /** A name without a bot takes no grant: the bot that gets it one day begins with none (L11, rule 19). */
  require(t: Tx, bot: string, space: string): void {
    if (!this.canHold(t, bot, space)) throw new XinuError('not_found', 'no such bot works in this space');
  }
}
