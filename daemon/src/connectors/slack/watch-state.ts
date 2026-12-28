import type { Json } from '@xinu/proto';
import { type Watched, patchState, retireQueued } from '../../scheduler/triggers/rows.ts';
import type { Tx } from '../../store/index.ts';
import type { ReplyPlace } from './reading.ts';
import { type Range, isConversation, isTs, newestOf, tsAt } from './types.ts';

/** It goes back and forth as JSON, and holds ids and times alone. */
export interface Armed {
  armed: number;
  /** A departure seen between looks. A quick rejoin starts after this point. */
  left?: Record<string, string>;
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

/** The watcher compares the saved state before each batch, including the last. Changing it here
 * discards a late look and makes the next one read the other conversations from their old places. */
export function retireMentions(
  t: Tx,
  account: string,
  watches: readonly Watched[],
  isThere: (id: string) => boolean,
  now: number,
  departed: readonly string[],
): void {
  const floor = tsAt(now);
  // A picker can see the departure after discovery but before even the first firing is queued.
  const retired = new Map(departed.map((id) => [id, floor]));
  const left = (key: string): boolean => {
    const n = namedIn(key);
    if (n?.account !== account || isThere(n.channel)) return false;
    retired.set(n.channel, newestOf(retired.get(n.channel) ?? floor, n.ts));
    return true;
  };
  retireQueued(t, 'message:slack', account, left, now);
  for (const w of watches) {
    if (w.state === null) continue;
    const state = JSON.parse(w.state) as State | Armed | null;
    if (state === null || state.isOff) continue;
    const current = 'places' in state ? state : null;
    const ids = new Set(Object.keys(current?.places ?? {}).filter((id) => !isThere(id)));
    // A first look can already be in flight. Even an established watch reads a new DM from arming.
    for (const id of retired.keys()) {
      const initial = current?.looked === undefined || current.incomplete || id.startsWith('D');
      if (initial || state.left?.[id] !== undefined) ids.add(id);
    }
    if (ids.size === 0) continue;
    state.left ??= {};
    for (const id of ids) {
      const last = current?.places[id] ?? state.left[id] ?? tsAt(state.armed);
      state.left[id] = newestOf(last, retired.get(id) ?? floor);
      delete current?.places[id];
      delete current?.looked?.[id];
      delete current?.older?.[id];
      delete current?.pending?.[id];
    }
    patchState(t, w, state as unknown as Json);
  }
}
