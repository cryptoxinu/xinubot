import type { HouseClass } from '@xinu/proto';
import { type Ability, type Kind, type Limits, TARGET_LIMITS, type Value } from './model.ts';

export type Class = HouseClass;

/** Lights, plugs, blinds, speakers, fans, a vacuum: whatever they are told, nobody is locked out and nothing burns. */
const OPEN: ReadonlySet<Kind> = new Set<Kind>([
  'light',
  'plug',
  'switch',
  'blind',
  'speaker',
  'fan',
  'vacuum',
]);
/** What closes a way or shuts a thing off, by its kind. */
const CLOSES: Partial<Record<Kind, readonly (readonly [Ability, Value])[]>> = {
  ...{ garage: [['cover', 0]], gate: [['cover', 0]] },
  alarm: [
    ['mode', 'armed'],
    ['mode', 'armed home'],
    ['mode', 'armed away'],
    ['mode', 'armed night'],
    ['power', 'on'],
  ],
  valve: [
    ['power', 'off'],
    ['cover', 0],
  ],
  cooker: [['power', 'off']],
  heater: [
    ['power', 'off'],
    ['mode', 'off'],
  ],
  thermostat: [['mode', 'off']],
};

/**
 * The table of R-476 and nothing else: what an act is comes from the kind of the thing and the value asked for, never
 * from a name or from who asks. What the table does not name is `guarded`, and so is all of a thing whose kind only a bot
 * has said (R-631): "off" may be the button that opens a garage.
 */
export function classOf(kind: Kind, ability: Ability, value: Value, limits: Limits): Class {
  if (limits.unsaid === true) return 'guarded';
  if (kind === 'other' || kind === 'camera' || kind === 'siren' || ability === 'camera') return 'guarded';
  if (kind === 'lock' || ability === 'lock')
    return ability === 'lock' && value === 'locked' ? 'safer' : 'guarded';
  if (CLOSES[kind]?.some(([a, v]) => a === ability && v === value) === true) return 'safer';
  if (OPEN.has(kind)) {
    if (limits.heats !== true) return 'open';
    return ability === 'power' && value === 'off' ? 'safer' : 'guarded';
  }
  if (kind === 'thermostat' && ability === 'target') {
    const { min = TARGET_LIMITS.min, max = TARGET_LIMITS.max } = limits;
    return typeof value === 'number' && value >= min && value <= max ? 'open' : 'guarded';
  }
  return 'guarded';
}

/**
 * An act that closes a way or shuts a thing off. Somebody may go to bed on the word that it is so, so what a thing of
 * these is stands only on its own word: until then it is said to be asked, and after that not to have said so.
 */
export const isSafer = (kind: Kind, ability: Ability, value: Value, limits: Limits): boolean =>
  classOf(kind, ability, value, limits) === 'safer';

/**
 * An act that shows nothing as done before the thing itself says so (R-537, rule 61): one that somebody goes to bed on, and
 * one that opens a way or lets something heat.
 */
export const needsItsWord = (kind: Kind, ability: Ability, value: Value, limits: Limits): boolean =>
  classOf(kind, ability, value, limits) !== 'open';

/**
 * Whether bots and rules have a choice of the owner's for this thing (R-478): each that a signature opens or switches on. A
 * thermostat has its limits instead, nobody but the owner looks through a camera, and through a program of a bot nothing of
 * this goes at all.
 */
export const hasChoice = ({
  kind,
  class: is,
  built,
}: {
  kind: Kind;
  class: Class;
  built?: boolean;
}): boolean => built !== true && is === 'guarded' && !['camera', 'thermostat', 'sensor'].includes(kind);

const EASY: ReadonlySet<Kind> = new Set(['light', 'speaker', 'blind', 'fan']);
/** What one tap sets back, and nobody misses meanwhile. On the owner's order it is done, and nothing is asked first (R-709). */
export const isEasy = ({ kind, leaveAlone }: { kind: Kind; leaveAlone: boolean }): boolean =>
  EASY.has(kind) && !leaveAlone;

/** What a tap on the tile may do: a part whose plain use needs a signature is `guarded` as a whole. */
export function classOfPart(kind: Kind, limits: Limits): Class {
  if (kind === 'sensor') return 'open';
  if (limits.unsaid === true) return 'guarded';
  if (kind === 'thermostat') return 'open';
  return OPEN.has(kind) && limits.heats !== true ? 'open' : 'guarded';
}
