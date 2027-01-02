import type { HealthComponent, KeepAwakeParams, KeepAwakeResult } from '@xinu/proto';

/** Three rounds of the look at the host, so that one missed round loses nothing (L85b, rule 11). */
const TTL_SECONDS = 15 * 60;
/** What the daemon asks Xinu Host for at its start and at each look at the host. */
export const STAY_AWAKE: KeepAwakeParams = { on: true, reason: 'service', ttlSeconds: TTL_SECONDS };

/** What it says instead while a nearly empty battery holds everything back: asleep the Mac needs the least of it. */
export const MAY_SLEEP: KeepAwakeParams = { on: false, reason: 'service', ttlSeconds: 0 };

/** Times are of `Clock.elapsed`, so this holds for one process only, as the hold itself does. */
export interface AwakeState {
  hasAsked: boolean;
  /** Until when the last hold that was given lasts. Null without one. */
  until: number | null;
  /** It was let go for the battery, and nobody refused it. */
  isLetGo?: true;
}
export const NOT_ASKED: AwakeState = { hasAsked: false, until: null };

/** `answer` is null when none came: then what was given before lasts until its time is over. */
export function awakeStep(
  before: AwakeState,
  askedAt: number,
  answer: KeepAwakeResult | null,
  maySleep = false,
): AwakeState {
  if (answer === null) return { ...before, hasAsked: true };
  if (maySleep) return { hasAsked: true, until: null, isLetGo: true };
  // Counted from the question: the hold began after it, so it never ends sooner than is said here.
  return { hasAsked: true, until: answer.active ? askedAt + TTL_SECONDS * 1000 : null };
}

export const isHeldAwake = (s: AwakeState, elapsed: number): boolean => s.until !== null && elapsed < s.until;

const LIMITS =
  'A closed lid on the battery, "Sleep" in the menu or an empty battery puts it to sleep all the same.';

export function awakeRow(s: AwakeState, elapsed: number): HealthComponent {
  const row = { component: 'host.awake', title: 'Staying awake' };
  if (!s.hasAsked) return { ...row, state: 'unknown', detail: 'Xinu Host has not been asked yet.' };
  if (s.isLetGo === true)
    return {
      ...{ ...row, state: 'degraded' },
      detail:
        'This Mac may fall asleep, because its battery or its UPS is nearly empty. Xinu Bot keeps it awake again once it is plugged in.',
    };
  return isHeldAwake(s, elapsed)
    ? { ...row, state: 'ok', detail: `Xinu Bot keeps this Mac from falling asleep by itself. ${LIMITS}` }
    : { ...row, state: 'degraded', detail: `This Mac may fall asleep. ${LIMITS}` };
}
