import type {
  ChangeNote,
  ComputerChallenge,
  ComputerTab,
  ErrorCode,
  FrameMeta,
  InputEvent,
  LookCheck,
} from '@xinu/proto';

export type { ChangeNote, ComputerChallenge, ComputerTab, FrameMeta, InputEvent, LookCheck };

/**
 * What the browser and a bot's own Mac fill, so that the view is the same for each (07, section 13.14). Who holds
 * control is known to the gate alone, so no source says it.
 */
export type ComputerId = `cmp_${string}`;
export type Holder = 'agent' | 'owner' | 'none';
export type Scope = 'full' | 'challenge' | 'public';
/** A scope in which only a part of the computer is the owner's. */
export type NarrowScope = Exclude<Scope, 'full'>;
export interface ControlState {
  holder: Holder;
  /** Rises at every change. */
  gen: number;
  since: number;
  deviceId?: string;
  takeId?: string;
  scope?: Scope;
}
export interface ComputerInfo {
  id: ComputerId;
  source: string;
  space: string;
  name: string;
  machine: string;
  state: 'awake' | 'asleep' | 'starting' | 'unavailable';
  reason?: ErrorCode;
  /** How long a start takes at most; shown while `starting`. */
  startsWithinMs?: number;
  size?: { width: number; height: number; scale: number };
  work?: { bot: string; runId: string };
}
/** Who asks, at every call. */
export interface Viewer {
  deviceId: string;
  sessionId: string;
  kind: 'view' | 'small';
}
export interface StreamWant {
  maxEdge: number;
  fps: number;
  kbps: number;
  /** A lease of this computer. Without one: the tab of the last act. */
  at?: string;
  /** The picture is cut to the check that waits for the owner, and nothing beside it is shown. */
  cut?: 'challenge';
}
export type Sink = (m: FrameMeta, data: Uint8Array) => void;
export interface Subscription {
  want(w: StreamWant): void;
  keyframe(): void;
  close(): void;
}
/** What an event of the owner's hit. */
export interface OwnerTarget {
  origin: string;
  path: string;
  role: string;
  label: string;
  /** For a password, a code or a card: nothing of it may be written down. */
  secret: boolean;
  otherTab: boolean;
}

export interface ComputerSource {
  readonly source: string;
  /** The tools whose calls are steps in its computers. */
  readonly tools: readonly string[];
  list(): ComputerInfo[];
  start(id: ComputerId, by: 'owner' | { runId: string }): Promise<ComputerInfo>;
  /** Refused while a bot is at work in it. */
  stop(id: ComputerId): Promise<void>;
  /** Capture runs only while one is open. It throws `not_found` for an `at` that is no lease of this computer. */
  subscribe(id: ComputerId, v: Viewer, want: StreamWant, sink: Sink): Subscription;
  /** Every other observer and mutator stops. Resolves once none is under way. */
  freeze(id: ComputerId, gen: number, keep: Viewer | null): Promise<void>;
  /** The bot may look and act again. A guest that retries tells the gate when it has confirmed. */
  thaw(id: ComputerId, gen: number, confirmed?: () => void): Promise<void>;
  /** Asked before every event of the owner's in a narrow scope. */
  allowed(
    id: ComputerId,
    scope: NarrowScope,
    e: InputEvent,
    o: { at?: string; signed: boolean },
  ): boolean | Promise<boolean>;
  /**
   * A name for what a narrow scope is given for: this check, this page without a sign-in. Null: there is none. It is
   * another one as soon as the page is another, and then the scope is over.
   */
  scopeKey(id: ComputerId, scope: NarrowScope, at?: string): string | null;
  /** The check that waits for the owner in this tab. */
  challenge?(id: ComputerId, at?: string): ComputerChallenge | null;
  /** The other tabs in work of the run whose tab is shown. */
  also?(id: ComputerId, at?: string): ComputerTab[];
  /** The tab that this run has in work, for a card that opens it. */
  tabOf?(id: ComputerId, runId: string): string | null;
  /** The picture as it is now, for "Last steps". Null for one that is not to be kept, such as after a login was filled in. */
  still?(id: ComputerId, o: { maxEdge: number; maxBytes: number }): Promise<Uint8Array | null>;
  /** Only in a take that is recorded. */
  target?(
    id: ComputerId,
    at: string | undefined,
    e: InputEvent,
  ): OwnerTarget | null | Promise<OwnerTarget | null>;
  input(id: ComputerId, e: InputEvent): Promise<void>;
  /** Every key and button that is down goes up. */
  releaseAll(id: ComputerId): Promise<void>;
  lookCheck(id: ComputerId): Promise<LookCheck>;
  /**
   * What may stand on a screen that outlives its state, asked while the computer is not awake: such as the one of a Mac that
   * rests, or that nobody can reach. Without it nothing is there then.
   */
  leftOver?(id: ComputerId): LookCheck;
  /** Only after the owner chose "Close it". */
  closeOwnerItems(id: ComputerId): Promise<void>;
  /** Origins or names of apps only. */
  note(id: ComputerId, fromGen: number): Promise<ChangeNote>;
  onChange(fn: (c: ComputerInfo) => void): void;
}
