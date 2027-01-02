import { Registry } from '../../registry.ts';
import type { ToolContext } from '../../tools/types.ts';

// What somebody sent the owner and the mask has kept back (L84b). A tool tells of it by place, never by words, and the
// vault asks the connector for that one message again once the owner wants to keep it. No model has a part in either.

/** Telegram is none of them: its messages are kept masked, and no bot can ask that service for an old one again. */
export type SentChannel = 'mail' | 'slack';
/** Where one message lies: its account, the conversation, and the message. */
export interface SentPlace {
  channel: SentChannel;
  account: string;
  thread: string;
  message: string;
}
/** A message as its service holds it, for code alone. */
export interface SentWords {
  text: string;
  /** Who sent it, as the owner knows them: an address, or the name that they gave themselves. */
  sender: string;
}
/** `text`: what the bot was given of it, after the mask. */
export type SentFound = SentPlace & { sender: string; text: string };

export interface SentReader {
  /** Null: it is not there any more, or it may not be read now. */
  read(at: SentPlace & { space: string }): Promise<SentWords | null>;
}
const readers = new Registry<SentChannel, SentReader>('reader of a message that was sent');
export const registerSentReader = (channel: SentChannel, r: SentReader): void => readers.add(channel, r);
export const sentReader = (channel: SentChannel): SentReader | undefined => readers.get(channel);

export type OffersToKeep = (
  ctx: Pick<ToolContext, 'threadId' | 'runId' | 'space'>,
  found: readonly SentFound[],
) => void;
const offers = new Registry<'vault', OffersToKeep>('offer to keep what was sent');
export const registerOfferToKeep = (fn: OffersToKeep): void => offers.add('vault', fn);
/** Tells the vault what a bot was given to read. Whether anything in it is worth an offer is decided there. */
export const wasShown: OffersToKeep = (ctx, found) => offers.get('vault')?.(ctx, found);
