import type { Attempt, MessageBlock, RequestWay, SessionProof } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';

/** How the owner has set the lock of their apps. */
export interface LockSettings {
  /** Off: the apps open as before, no request is held, and each act asks for its own signature. */
  isOn: boolean;
  /** So long without use, then the app closes. */
  idleMinutes: number;
  /** The PIN is asked beside the face or finger. */
  alsoPin: boolean;
  /** The code of the device opens too. */
  passcode: boolean;
  /** What the owner set up before rests while no app is open. */
  pausesStanding: boolean;
}

/** An order as it came, before anything was taken out of it. */
export interface GivenOrder {
  deviceId: string;
  op: string;
  threadId: string;
  /** The words, as the app signed them. */
  words: unknown;
  session?: SessionProof;
  way?: RequestWay;
}

/** What is known of who said it: `messages.proof`. Null: the device has never opened a session. */
export type OrderProof = `session:${string}` | `held:${string}` | `closed:${RequestWay}` | null;

/** The owner's sessions (R-703). */
export interface OwnerSessions {
  settings(r: Reader): LockSettings;
  /** Whether an app of the owner is open now, on any device. */
  anyOpen(r: Reader): boolean;
  /** Whether work that goes on alone rests now, because no app is open and the owner chose that. */
  isPaused(r: Reader, run: Run): boolean;
  /** The owner is told that something rested, once until they open an app. */
  tellPaused(t: Tx, run: Pick<Run, 'space'>): void;
  /**
   * Whose order this is. It throws `bad_signature` for a proof that was not made with the key of its session, and keeps
   * that for the page "Who tried".
   */
  check(o: GivenOrder): void;
  /**
   * The same in the transaction that stores the order, which counts as use of the app. Where the session that it names is
   * over it throws `needs_approval` with the reason `app_closed` and nothing is stored: the app has the owner in front of
   * it, so it asks for their face there and sends the same order again.
   */
  proofOf(t: Tx, o: GivenOrder): OrderProof;
}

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
  heldId?: string;
  /** What became of it, in one plain sentence. */
  done: string;
  /** The owner is told at once, also of the first one. */
  isUrgent?: true;
}

/** The page "Who tried" (R-704). Any lane that finds a try notes it here, and nothing else tells the owner of it. */
export interface OwnerAttempts {
  /** Tries that are alike within an hour are one row, and all that is new shares one notice. */
  note(t: Tx, tried: Tried): string;
  isBlocked(r: Reader, way: RequestWay, address: string): boolean;
}

/** A request that came by another way than an open app. */
export interface OutsideRequest {
  way: RequestWay;
  who: string;
  address?: string;
  bot: string;
  space: string;
  blocks: readonly MessageBlock[];
}

/** What waits for the owner because no app was open (R-704). */
export interface HeldRequests {
  /**
   * Keeps a request for the owner. The caller has made sure that it comes from the owner's own account or number, and does
   * nothing else with it. Null: nothing is kept, as the owner has blocked that address, or it was a word that stops: that
   * has stopped the bot at once.
   */
  hold(t: Tx, q: OutsideRequest): string | null;
  /**
   * What is done with a message that comes while the app is closed and an ordered job is at work in its talk (R-707): it
   * waits by itself, in a run of its own that is over, and the job goes on. Null: there is no such job, or it is proved.
   */
  besideJob(
    r: Reader,
    threadId: string,
    proof: string | undefined,
  ): ((t: Tx, messageId: string) => string) | null;
  /** The same for a message that stands in a talk already. A second time it is still one. */
  holdMessage(t: Tx, messageId: string): string | null;
}

declare module '../host.ts' {
  interface PortMap {
    ownerSessions: OwnerSessions;
    ownerAttempts: OwnerAttempts;
    heldRequests: HeldRequests;
  }
}
