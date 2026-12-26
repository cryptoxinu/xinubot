import type { ErrorCode } from '@xinu/proto';
import type { MacFacts } from './precheck.ts';
import type { MacSize } from './types.ts';

/** What the life of a guest asks of the rest. The module joins them to the real ones, a test to simulated ones. */

/** A place among the large parts of this host (R-560). `giveBack` is called once, when the process of the guest has ended. */
export interface MacAdmission {
  take(need: {
    memoryBytes: number;
    diskBytes: number;
    volumeFreeBytes?: number;
  }): Promise<{ ok: true; giveBack(): void } | { ok: false; code: ErrorCode; why: string }>;
}

/** It opens the socket of the proxy for a guest and nothing else. Xinu Host knows where that lies. */
export interface MacCredential {
  id: string;
  username: string;
  password: string;
}
export interface MacProxy {
  readonly isUp: boolean;
  issue(space: string): Promise<MacCredential>;
  /** Also closes its open connections. */
  revoke(id: string): void;
}

/**
 * How far an attempt is. `making`: the page at the Mac makes a guest. `ready`: somebody is signed in inside, the desktop
 * stands and the relay answered once. A hello comes earlier.
 */
export type Stage = 'making' | 'started' | 'hello' | 'desktop' | 'ready' | 'off' | 'failed';
export interface MachineStatus {
  /** Of the process that runs, or of the last one. Null: there is none. */
  attempt: number | null;
  stage: Stage;
  /** What is free where the guest's files lie. */
  volumeFree?: number;
}

/** The namespace `vm` of Xinu Host. Every call answers at once; how far things are says `status`. */
export interface MacMachine {
  facts(space: string): Promise<MacFacts>;
  start(o: { space: string; attempt: number; size: MacSize; proxy: MacCredential }): Promise<void>;
  /** Asks the guest to shut down, or ends it by force. */
  stop(attempt: number, force: boolean): Promise<void>;
  /** The way out and the input are closed and the guest stands still when this answers. Then it shuts down. */
  pause(attempt: number): Promise<void>;
  status(): Promise<MachineStatus>;
}

/** What outlives the daemon. */
export interface MacKept {
  /** Attempts in a row that never were ready. */
  failures: number;
}
