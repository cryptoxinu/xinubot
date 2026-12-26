import type { ErrorCode } from '@xinu/proto';

/**
 * What the browser and a bot's own Mac fill, so that the view is the same for each (07, section 13.14). The view, its
 * socket, and who holds control are L54's.
 */
export type ComputerId = `cmp_${string}`;
export type Holder = 'agent' | 'owner' | 'none';
export interface ControlState {
  holder: Holder;
  /** Rises at every change. */
  gen: number;
  since: number;
  deviceId?: string;
  takeId?: string;
  scope?: 'full' | 'challenge' | 'public';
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
export interface Viewer {
  deviceId: string;
  sessionId: string;
  kind: 'view' | 'small';
}
/** A change of control is told with where things stood before and after, by origin or name of an app alone. */
export interface ChangeNote {
  fromGen: number;
  toGen: number;
  before: string[];
  after: string[];
}
export interface LookCheck {
  ok: boolean;
  why: ('filled_field' | 'password_field' | 'owner_tab')[];
}
