/** On its battery and under this, nothing new begins in the background (R-332, point 2). */
export const LOW_PERCENT = 20;
/** Under this everything pauses, before macOS switches the Mac off. */
export const EMPTY_PERCENT = 10;
/** Above this, and plugged in, all goes on as before. */
export const BACK_PERCENT = 15;
/** Whose word the pause is. Only a pause under this name is ended here. */
export const PAUSED_BY_POWER = 'power';

/** Null for what nobody could read. A Mac without a battery says `none`. */
export interface HostPower {
  onMains: boolean | null;
  battery: number | 'none' | null;
}

export interface PowerState {
  phase: 'normal' | 'low' | 'empty';
  /** The owner has heard that the battery is low. Said again only after it was above the mark. */
  isSaid: boolean;
  /** The pause was asked for in this phase. Whoever ends it by hand is not paused again. */
  hasPaused: boolean;
}

/** To be done in this order. `tell` is the event `host.low_power`, after the dispatches in flight. */
export type PowerEffect =
  | { do: 'notice'; code: 'host_battery_low'; text: string }
  | { do: 'pause'; by: typeof PAUSED_BY_POWER }
  | { do: 'tell'; percent: number }
  | { do: 'resume'; by: typeof PAUSED_BY_POWER };

export const POWER_AT_FIRST: PowerState = { phase: 'normal', isSaid: false, hasPaused: false };

/** The level of the battery, or null when it was not read. */
export const percentOf = (battery: HostPower['battery']): number | null =>
  typeof battery === 'number' && battery >= 0 && battery <= 100 ? battery : null;

/** Whether work that nobody waits for may begin. */
export const allowsBackground = (s: PowerState): boolean => s.phase === 'normal';

/**
 * What one reading changes (L85b, rule 12). `pausedBy` is whose pause stands now, or null: one of the owner is never
 * taken over and never ended. The state is stored in the transaction that does the effects, as the Mac may switch off
 * between the two.
 */
export function powerStep(
  before: PowerState,
  power: HostPower,
  pausedBy: string | null,
): { state: PowerState; effects: PowerEffect[] } {
  const same = { state: before, effects: [] };
  const percent = power.onMains === true && power.battery === 'none' ? 100 : percentOf(power.battery);
  // What was not read changes nothing: neither a pause nor its end hangs on a guess.
  if (power.onMains === null || percent === null) return same;
  if (power.onMains) {
    if (percent <= BACK_PERCENT) return same;
    return {
      state: { phase: 'normal', isSaid: before.isSaid && percent < LOW_PERCENT, hasPaused: false },
      effects: pausedBy === PAUSED_BY_POWER ? [{ do: 'resume', by: PAUSED_BY_POWER }] : [],
    };
  }
  // On the battery it only goes down: a level that reads a little higher takes no step back.
  if (percent < EMPTY_PERCENT || before.phase === 'empty') return empty(before, percent, pausedBy);
  if (percent >= LOW_PERCENT && before.phase === 'normal') return { state: POWER_AT_FIRST, effects: [] };
  return {
    state: { ...before, phase: 'low', isSaid: true },
    effects: before.isSaid ? [] : [{ do: 'notice', code: 'host_battery_low', text: lowWords(percent) }],
  };
}

function empty(
  before: PowerState,
  percent: number,
  pausedBy: string | null,
): { state: PowerState; effects: PowerEffect[] } {
  // Another pause may end while the battery is still empty, as that of an update does. Then this one takes its place.
  const pauses = pausedBy === null && !before.hasPaused;
  const effects: PowerEffect[] = [];
  if (pauses) effects.push({ do: 'pause', by: PAUSED_BY_POWER });
  if (before.phase !== 'empty') effects.push({ do: 'tell', percent });
  const hasPaused = before.hasPaused || pauses || pausedBy === PAUSED_BY_POWER;
  return { state: { phase: 'empty', isSaid: true, hasPaused }, effects };
}

const lowWords = (percent: number): string =>
  `This Mac is not plugged in and its battery is at ${percent} percent. Xinu Bot starts no new background work until ` +
  `it is plugged in again, and pauses under ${EMPTY_PERCENT} percent.`;
