import type { Attempt, RequestWay } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

/** One try, by whoever: a request while the app was closed, a wrong PIN, a new device, an imitator, a harmful file. */
export interface Tried {
  kind: Attempt['kind'];
  way: RequestWay;
  /** A name as the owner knows it: a device, an account, a person. */
  who: string;
  /** The account, address or number that it came from: what "Block" blocks. */
  address?: string;
  /** What was asked, in its own words. */
  asked?: string;
  deviceId?: string;
  /** The connected account from which it came, with which its words go. */
  account?: string;
  /** The message that it is about, with which its words go. */
  messageId?: string;
  /** What became of it, in one plain sentence. */
  done: string;
  /** The owner is told at once, also of the first one. */
  isUrgent?: true;
  /** It stands on the page, and nobody is told: nothing was wanted yet. */
  isQuiet?: true;
  /** What the notice says, in one plain sentence, in the place of the usual one. */
  line?: string;
}

/**
 * The page "Who tried" (R-704). Any lane that finds a try notes it here, and nothing else tells the owner of it. It has
 * nothing to do with the lock of the apps: it works in every build, and a fault in it ends nobody's work.
 */
export interface OwnerAttempts {
  /** Tries that are alike within an hour are one row, and all that is new shares one notice. Empty: it could not be noted. */
  note(t: Tx, tried: Tried): string;
  isBlocked(r: Reader, way: RequestWay, address: string): boolean;
  /** Blocks the address of this try, or lets it in again; without `blocked` the other of the two. Gives whether it is blocked now. */
  block(t: Tx, id: string, blocked?: boolean): boolean;
}

declare module '../host.ts' {
  interface PortMap {
    ownerAttempts: OwnerAttempts;
  }
}
