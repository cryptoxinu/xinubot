import { type Reader as EngineReader, isHeldBy } from '../engine/rows.ts';
import type { NetworkNotes } from '../house/home-network.ts';
import type { SqlDriver, Tx } from '../store/index.ts';
import type { PowerState } from './power.ts';
import type { ReadinessState } from './readiness.ts';

/** What has to outlast the process, and the Mac. All of it is about this Mac: no backup and no export holds it. */
export interface HostState {
  /** `isLidSaid`: the owner of a laptop has heard once what a closed lid does on the battery. */
  readiness: { rows: ReadinessState; isLidSaid: boolean };
  /** `tells`: `host.low_power` is still to be said, with this level. */
  power: PowerState & { tells?: number };
  /** A restart that was signed. `stopping` until nothing works any more. `isBack`: the Mac has started anew since. */
  restart: {
    expectedBackAt: number;
    phase: 'stopping' | 'ready';
    at: number;
    cardId?: string;
    isBack?: true;
  };
  /** When the Mac had started that a daemon saw last. */
  seen: { boot: number };
  /** The last time that the Mac came back. */
  returned: {
    from: number;
    until: number;
    boot: number;
    isPlanned: boolean;
    isTold: boolean;
    /** The first look at which nothing held the work back: what was missed is made up for from there. */
    since?: number;
    cardId?: string;
  };
  /** What is known of the networks that this Mac was in, beside the homes that last (R-464, R-628). */
  networks: NetworkNotes;
}
type Reader = Pick<SqlDriver, 'prepare'> | Pick<Tx, 'prepare'>;

export function hostState<K extends keyof HostState>(r: Reader, key: K): HostState[K] | null {
  const row = r.prepare('SELECT value FROM host_state WHERE key = ?').get([key]);
  return row === undefined ? null : (JSON.parse(String(row['value'])) as HostState[K]);
}

/**
 * Whether the Mac may fall asleep: a nearly empty battery holds everything back, so nothing is lost by it. Plugged in it
 * stays awake, for asleep nobody would see that the battery is charged.
 */
export const letsSleep = (r: EngineReader): boolean =>
  isHeldBy(r, 'power') && hostState(r, 'power')?.fed === undefined;

/** Null takes it away. */
export function setHostState<K extends keyof HostState>(
  t: Tx,
  key: K,
  value: HostState[K] | null,
  now: number,
): void {
  if (value === null) return void t.prepare('DELETE FROM host_state WHERE key = ?').run([key]);
  t.prepare(
    `INSERT INTO host_state (key, value, created_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run([key, JSON.stringify(value), now]);
}
