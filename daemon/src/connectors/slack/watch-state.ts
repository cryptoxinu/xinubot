import type { ReplyPlace } from './reading.ts';
import { type Range, isConversation, isTs } from './types.ts';

/** It goes back and forth as JSON, and holds ids and times alone. */
export interface Armed {
  armed: number;
  /** New messages may start no work here, so nobody waits for a look. */
  isOff?: true;
}
export interface State extends Armed {
  /** Under which signature and which sign-in. What came under another one is no news. */
  activation: string;
  binding: number;
  /** From here on a message is news. */
  began: string;
  /** Up to where each conversation was read. */
  places: Record<string, string>;
  /** When each was read last, whether or not anything new stood there. A state from before this was kept has none. */
  looked?: Record<string, number>;
  /** Which conversation is the first of the next look. */
  turn: number;
  incomplete?: boolean;
  refused?: string[];
  /** Bursts are read from newest to oldest in bounded slices. Never move the live place backwards. */
  pending?: Record<string, Range[]>;
  /** Conversations with more starts of threads than one look reads. Those further back are gone through over several looks. */
  older?: Record<string, ReplyPlace>;
}

export function namedIn(key: string): { account: string; channel: string; ts: string } | null {
  const [kind, account = '', channel = '', ts = '', ...more] = key.split(':');
  return kind === 'slack' && more.length === 0 && isConversation(channel) && isTs(ts)
    ? { account, channel, ts }
    : null;
}
