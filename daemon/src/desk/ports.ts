import type { ErrorCode } from '@xinu/proto';
import type { MacFacts } from './precheck.ts';
import type { MacSize } from './types.ts';

/** What the life of a guest asks of the rest. The module joins them to the real ones, a test to simulated ones. */

/** A place among the large parts of this host (R-560). `giveBack` is called once, when the process of the guest has ended. */
export interface MacNeed {
  memoryBytes: number;
  diskBytes: number;
  /** What of that its volume keeps for it already. */
  keptBytes: number;
  /** What it takes from the start disk beside its own volume. */
  besideBytes: number;
  volumeFreeBytes?: number;
  /** The place stays taken for as long as the owner keeps the guest always ready. */
  isKept?: boolean;
}

export interface MacAdmission {
  take(need: MacNeed): Promise<{ ok: true; giveBack(): void } | { ok: false; code: ErrorCode; why: string }>;
  recheck(need: MacNeed): Promise<{ ok: true } | { ok: false; code: ErrorCode; why: string }>;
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
  /** Whether somebody can say by which address the internet sees this home. It is asked for anew when that is old. */
  knowsHome(): Promise<boolean>;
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
  /** Its processors stand still. */
  isResting?: boolean;
  /** What its helper last read inside, each minute while it is awake. */
  inside?: MacInside;
  /** Another installation on this host is at work, so it goes. */
  hostInUse?: boolean;
}
/** How it stands with memory and disk inside the guest (R-586, point 16). */
export interface MacInside {
  level: 'normal' | 'warn' | 'critical';
  swapBytes: number;
  diskFreeBytes: number;
}

/** The namespace `vm` of Xinu Host. Every call answers at once; how far things are says `status`. */
export interface MacMachine {
  facts(space: string): Promise<MacFacts>;
  /** `copyFirst`: the copy `before_run` is taken anew before it begins, and when it cannot be nothing begins. */
  start(o: {
    space: string;
    attempt: number;
    size: MacSize;
    proxy: MacCredential;
    copyFirst: boolean;
  }): Promise<void>;
  /** Asks the guest to shut down, or ends it by force. */
  stop(attempt: number, force: boolean): Promise<void>;
  /** The way out and the input are closed and the guest stands still when this answers. Then it shuts down. */
  pause(attempt: number): Promise<void>;
  /** The same, and then it stays as it is until somebody wakes it. */
  rest(attempt: number): Promise<void>;
  /**
   * The processors go on, the clock is set from the host, and then the relay opens with this credential. Without one it
   * stays shut. `ready` is said anew after that.
   */
  wake(attempt: number, proxy: MacCredential | null): Promise<void>;
  status(): Promise<MachineStatus>;
}

/** The owner keeps the guest always ready: who holds that decides what the life of an attempt leaves open. */
export interface MacKeeper {
  /** The size of the guest that keeps its place now, in MB. Null: spare hours. */
  readonly memoryMb: number | null;
  /** Memory is short, so nothing wakes. */
  readonly isShort: boolean;
  /** Nobody has needed the guest for a while. */
  idle(): void;
  /** Its process has ended. `isFault`: nobody had asked it to. */
  ended(isFault: boolean): void;
  heard(said: MachineStatus): void;
}

/** What outlives the daemon. */
export interface MacKept {
  /** Attempts in a row that never were ready. */
  failures: number;
}
