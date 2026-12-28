/** On its battery and under this, nothing new begins in the background (R-332, point 2). */
export const LOW_PERCENT = 20;
/** Under this everything pauses, before macOS switches the Mac off. */
export const EMPTY_PERCENT = 10;
/** Above this, and plugged in, all goes on as before. */
export const BACK_PERCENT = 15;
/** Plugged in for so long with a level that does not fall, all goes on too: the charger holds the Mac, whatever it reads. */
export const FED_MS = 30 * 60_000;
/** Whose hold it is. Only this one is ended here. */
export const PAUSED_BY_POWER = 'power';

/** Null for what nobody could read. A Mac without a battery and without a UPS says `none`. */
export interface HostPower {
  onMains: boolean | null;
  battery: number | 'none' | null;
  /** The Mac has no battery, and a box beside it bridges a power cut: the level is of that. */
  isUps?: true;
}

export interface PowerState {
  phase: 'normal' | 'low' | 'empty';
  /** The owner has heard that the battery is low. Said again only after it was above the mark. */
  isSaid: boolean;
  /** Plugged in, and the level is low or not read: since when it does not fall, and what it was last. */
  fed?: { since: number; level: number | null };
  /** The level was not read when it was looked at last. */
  isUnread?: true;
  /** What is low is a UPS and no battery. */
  isUps?: true;
}

/** To be done in this order. `tell` is the event `host.low_power`, after the dispatches in flight. */
export type PowerEffect =
  | { do: 'notice'; code: 'host_battery_low'; text: string }
  | { do: 'pause'; by: typeof PAUSED_BY_POWER }
  | { do: 'tell'; percent: number }
  | { do: 'resume'; by: typeof PAUSED_BY_POWER };

export const POWER_AT_FIRST: PowerState = { phase: 'normal', isSaid: false };

/** The level of the battery, or null when it was not read. */
export const percentOf = (battery: HostPower['battery']): number | null =>
  typeof battery === 'number' && battery >= 0 && battery <= 100 ? battery : null;

/** Whether work that nobody waits for may begin. */
export const allowsBackground = (s: PowerState): boolean => s.phase === 'normal';

/**
 * What one reading changes (L85b, rule 12). `holds`: the battery holds everything back now. Whoever else does so beside it
 * makes no difference here. The state is stored in the transaction that does the effects, as the Mac may switch off
 * between the two.
 */
export function powerStep(
  before: PowerState,
  power: HostPower,
  holds: boolean,
  now: number,
): { state: PowerState; effects: PowerEffect[] } {
  if (power.onMains === null) return { state: before, effects: [] };
  const { state, effects } = stepOf(before, power, holds, now);
  // Whose level it is stands beside each step that lasts, for the words that say why.
  const rest = { ...state };
  delete rest.isUps;
  return {
    state: power.isUps === true && state.phase !== 'normal' ? { ...rest, isUps: true } : rest,
    effects,
  };
}

function stepOf(
  before: PowerState,
  power: HostPower,
  holds: boolean,
  now: number,
): { state: PowerState; effects: PowerEffect[] } {
  const same = { state: before, effects: [] };
  const percent = power.onMains === true && power.battery === 'none' ? 100 : percentOf(power.battery);
  if (power.onMains === true) return onMains(before, percent, holds, now);
  // What was not read is no reason to begin a pause. One that stands goes on, and says why.
  if (percent === null)
    return before.phase === 'normal' ? same : { state: { ...plain(before), isUnread: true }, effects: [] };
  // On the battery it only goes down: a level that reads a little higher takes no step back.
  if (percent < EMPTY_PERCENT || before.phase === 'empty') return empty(before, percent, holds);
  if (percent >= LOW_PERCENT && before.phase === 'normal') return { state: POWER_AT_FIRST, effects: [] };
  return {
    state: { phase: 'low', isSaid: true },
    effects: before.isSaid
      ? []
      : [{ do: 'notice', code: 'host_battery_low', text: lowWords(percent, power.isUps === true) }],
  };
}

const plain = ({ phase, isSaid }: PowerState): PowerState => ({ phase, isSaid });

/** Plugged in nothing begins to pause. What stands ends with a level that lasts, or once the level has long not fallen. */
function onMains(
  before: PowerState,
  percent: number | null,
  holds: boolean,
  now: number,
): { state: PowerState; effects: PowerEffect[] } {
  if (before.phase === 'normal' && !holds && (percent === null || percent <= BACK_PERCENT))
    return { state: before, effects: [] };
  const last = before.fed?.level ?? null;
  const falls = percent !== null && last !== null && percent < last;
  const since = before.fed === undefined || falls ? now : Math.min(before.fed.since, now);
  const lasts = percent !== null && percent > BACK_PERCENT;
  if (!lasts && now - since < FED_MS)
    return {
      state: {
        ...plain(before),
        fed: { since, level: percent ?? last },
        ...(percent === null ? { isUnread: true } : {}),
      },
      effects: [],
    };
  return {
    state: { phase: 'normal', isSaid: before.isSaid && (percent === null || percent < LOW_PERCENT) },
    effects: holds ? [{ do: 'resume', by: PAUSED_BY_POWER }] : [],
  };
}

/** Why the battery holds everything back, and what ends that. */
export function heldWords(s: PowerState | null): string {
  if (s?.isUps === true) return boxWords(s);
  if (s?.fed !== undefined)
    return s.isUnread === true
      ? 'This Mac is plugged in, but the level of its battery cannot be read. Everything goes on by itself within half an hour, or now with “Resume”.'
      : 'This Mac is plugged in, and its battery is still nearly empty. Everything goes on once it is charged a little, within half an hour if it does not get emptier, or now with “Resume”.';
  return s?.isUnread === true
    ? 'The battery of this Mac was nearly empty, and its level cannot be read now. Everything goes on once this Mac is plugged in.'
    : 'The battery of this Mac is nearly empty. Everything goes on once it is plugged in and charged a little.';
}

function boxWords(s: PowerState): string {
  if (s.fed !== undefined)
    return s.isUnread === true
      ? 'The power is there, but the level of the UPS of this Mac cannot be read. Everything goes on by itself within half an hour, or now with “Resume”.'
      : 'The power is back, and the UPS of this Mac is still nearly empty. Everything goes on once it is charged a little, within half an hour if it does not get emptier, or now with “Resume”.';
  return s.isUnread === true
    ? 'The UPS of this Mac was nearly empty, and its level cannot be read now. Everything goes on once the power is back.'
    : 'The UPS of this Mac is nearly empty. Everything goes on once the power is back and it is charged a little.';
}

function empty(
  before: PowerState,
  percent: number,
  holds: boolean,
): { state: PowerState; effects: PowerEffect[] } {
  const effects: PowerEffect[] = holds ? [] : [{ do: 'pause', by: PAUSED_BY_POWER }];
  if (before.phase !== 'empty') effects.push({ do: 'tell', percent });
  return { state: { phase: 'empty', isSaid: true }, effects };
}

const lowWords = (percent: number, isUps: boolean): string =>
  isUps
    ? `This Mac runs on its UPS, which is at ${percent} percent. Xinu Bot starts no new background work until the power ` +
      `is back, and pauses under ${EMPTY_PERCENT} percent.`
    : `This Mac is not plugged in and its battery is at ${percent} percent. Xinu Bot starts no new background work until ` +
      `it is plugged in again, and pauses under ${EMPTY_PERCENT} percent.`;
