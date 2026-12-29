import type { Json } from '@xinu/proto';

/** What a speaker is not set above. `isNight`: that is less than the owner allows, for what they did not ask for themselves. */
export interface Ceiling {
  volume: number;
  isNight?: true;
}
/** By night, for what the owner did not ask for themselves. */
export const byNight = (volume: number): number => Math.round(volume / 2);
/** The volume in what a speaker tells or is asked, where there is one. */
export function volumeIn(v: Json | undefined): number | undefined {
  const n = typeof v === 'object' && v !== null && !Array.isArray(v) ? v['volume'] : undefined;
  return typeof n === 'number' ? n : undefined;
}
/** "Louder" above 0 and "quieter" below it. 0: neither was asked. */
export const stepIn = (v: Json): number =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? Number(v['step'] ?? 0) : 0;
/** A volume that was asked for, and not more than it may be. */
export function clipped(value: Json, most: Ceiling | undefined): { value: Json; isCut: boolean } {
  const n = volumeIn(value);
  if (n === undefined || most === undefined || n <= most.volume) return { value, isCut: false };
  return { value: { volume: most.volume }, isCut: true };
}

/** Of what it is now, for "a bit", for the plain word and for "much". The ear hears shares and no numbers. */
const SHARES = [0.15, 0.3, 0.5] as const;
/** The least that anybody hears. */
const LEAST = [1, 2, 4] as const;

/**
 * The volume after "louder" (1 to 3) or "quieter" (-1 to -3). It goes no higher than `most`; one that is above it already
 * stays there for "louder", and "quieter" brings it back under it. That does not end in silence before it is at 1.
 */
export function stepped(now: number, step: number, most: number): number {
  const n = Math.min(3, Math.abs(step)) - 1;
  const by = Math.max(LEAST[n] ?? 2, Math.round(now * (SHARES[n] ?? 0.3)));
  if (step > 0) return Math.max(now, Math.min(most, now + by));
  return now <= 1 ? 0 : Math.min(most, Math.max(1, now - by));
}
