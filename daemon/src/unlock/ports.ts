import type { RequestWay, SessionProof } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';

/** How the owner has set the lock of their apps. */
export interface LockSettings {
  /** Off: the apps open as before, and each act asks for its own signature. */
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

/** What is known of who said it: `messages.proof`. Null: the device has never opened a session. `held`: "It was me". */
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
  /**
   * The talk in which words of this proof go on, where it is not the one that they were sent to: what comes while the app is
   * closed joins no work that the owner has ordered (R-707).
   */
  ownTalk(t: Tx, q: { threadId: string; proof: string | undefined; deviceId: string }): string | null;
}

declare module '../host.ts' {
  interface PortMap {
    ownerSessions: OwnerSessions;
  }
}
