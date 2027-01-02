import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';
import type { AutomationId } from './automation.ts';

/** A system of the same bot, by its short name, and one of the names under which it takes results. */
export interface FeedTo {
  system: string;
  feed: string;
}
/** What the systems (L41a) do for a routine that hands its results to one of them. */
export interface Feeds {
  /** Throws for a system that is not there, or that takes nothing by this name. */
  check(r: Reader, from: { bot: string; space: string }, to: FeedTo): void;
  /** What the owner calls that system. Null: it is not there. */
  nameOf(r: Reader, bot: string, to: FeedTo): string | null;
  /** In the transaction that delivers: these cards are the results of one firing. */
  fed(t: Tx, from: AutomationId & { space: string }, to: FeedTo, o: { key: string; cards: string[] }): void;
}
let feeds: Feeds | null = null;
/** In `wire`. A second one takes the place of the first, as when a daemon begins again in the same process. */
export const registerFeeds = (f: Feeds): void => void (feeds = f);
/** Null: this start has no systems. */
export const findFeeds = (): Feeds | null => feeds;
