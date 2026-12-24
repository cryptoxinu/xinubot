import type { HouseKind, HouseState } from '@xinu/proto';
import type { Candidate, HouseFault } from '@xinu/proto/house';
import { type Ability, type Value, stateOf } from './model.ts';

// Every sentence that the house says (R-474, R-488). A name in one of them can come from a device: it is quoted text.

export const NOT_HOME = 'The server is not at home.';
export const NEVER_HOME = 'The server Mac is not at your home, so it cannot see your devices by itself.';
export const RECONNECTING = 'Reconnecting to the house';
export const NOTHING_YET = 'No devices yet. Put one in pairing mode, or tell me what you have.';
export const WHICH = 'Which one?';
export const NOT_OPENED: Partial<Record<HouseKind, string>> & { any: string } = {
  lock: 'Not built yet: I can show the lock and lock it, not unlock it.',
  garage: 'Not built yet: I can show the garage door, not open it.',
  gate: 'Not built yet: I can show the gate, not open it.',
  alarm: 'Not built yet: I can show the alarm, not disarm it.',
  any: 'Not built yet: this needs your signature, and I cannot ask for it yet.',
};
export const refusal = (kind: HouseKind): string => NOT_OPENED[kind] ?? NOT_OPENED.any;
export const TOO_MANY =
  'That is more than 30 changes a minute for one thing, or 120 for the house. I stopped.';

export const PAIRING: Readonly<Record<'wrong_code' | 'no_room' | 'no_answer' | 'failed', string>> = {
  wrong_code: 'That code did not work. Open pairing mode again; a code lasts 15 minutes.',
  no_room: 'This device has no room for one more controller. Remove one in its own settings.',
  no_answer: 'The device stopped answering before it was added. Try again.',
  failed: 'That did not work. Nothing was added.',
};
export const pairingOf = (why: HouseFault['why']): keyof typeof PAIRING =>
  why === 'wrong_code' || why === 'no_room' || why === 'no_answer' ? why : 'failed';
export const STILL_LISTED = 'It may still list Xinu Bot as a connected service.';
export const behind = (bridge: string): string =>
  `This comes through ${bridge}. Remove it in the app of the bridge, or remove the whole bridge here.`;

export const added = (names: readonly string[], room: string | null): string =>
  room === null ? `Added: ${names.join(', ')}. No room yet.` : `Added: ${names.join(', ')}, in ${room}.`;
/** After the line of an adding, while no list of the makers' roots is here that names its maker (CHANGES 437). */
export const UNKNOWN_MAKER = 'I could not check who made it.';
export const handedOver = (bridge: string, n: number): string =>
  `${bridge} handed over ${n === 1 ? '1 thing' : `${n} things`}. What it does not pass on stays in its own app.`;

/** "The front door" for a door, a gate or a lock, whose name is a thing; a name of the owner's for a lamp stays bare. */
const thing = (name: string, kind: HouseKind): string =>
  (kind === 'lock' || kind === 'garage' || kind === 'gate') && /^[A-Z][a-z]+( [a-z]+)*$/.test(name)
    ? `The ${name[0]?.toLowerCase()}${name.slice(1)}`
    : name;

/** An act that nothing confirmed. */
export function didNot(name: string, kind: HouseKind, ability: Ability, value: Value): string {
  if (ability === 'lock' && value === 'locked') return `${thing(name, kind)} did not lock.`;
  if (ability === 'cover' && value === 0) return `${thing(name, kind)} did not close.`;
  return `${name} did not answer.`;
}

const degrees = (tenths: number): string => `${tenths / 10}°`;
/** A value in one or two words, for a line that says what was done. */
export function saying(ability: Ability, value: Value): string {
  if (typeof value === 'string') return ability === 'cover' && value === 'stop' ? 'stopped' : value;
  if (ability === 'target') return degrees(Number(value));
  if (ability === 'white') return `${Number(value)} K`;
  if (ability === 'cover') return value === 0 ? 'closed' : value === 100 ? 'open' : `${Number(value)}% open`;
  if (ability === 'colour') return 'in that colour';
  if (typeof value === 'number') return `${value}%`;
  const volume = (value as { volume?: number } | null)?.volume;
  return volume === undefined ? 'set' : `volume ${volume}`;
}
export const done = (names: readonly string[], ability: Ability, value: Value): string =>
  names.length <= 3
    ? `${names.join(', ')}: ${saying(ability, value)}.`
    : `${names.length} things: ${saying(ability, value)}.`;
/** Before anything is done: how many, and to what. */
export const wouldDo = (n: number, ability: Ability, value: Value): string =>
  `${n} things to ${saying(ability, value)}. Do it?`;
/** Sent, and nothing has said yet that it is so. */
export const sent = (names: readonly string[], ability: Ability, value: Value): string =>
  `${names.length <= 3 ? names.join(', ') : `${names.length} things`}: ${saying(ability, value)}, not confirmed yet.`;
/** What "everything" did not touch, by name (rule 25). */
export const leftOut = (names: readonly string[]): string =>
  names.length === 0
    ? ''
    : names.length <= 4
      ? ` Left as they are: ${names.join(', ')}.`
      : ` Left as they are: ${names.slice(0, 3).join(', ')} and ${names.length - 3} more.`;

interface Said {
  name: string;
  kind: HouseKind;
  state: HouseState[];
  reach: string;
}
/** The one sentence above the rooms: how much is on, the door, and then what is wrong, or how warm it is. */
export function sentence(parts: readonly Said[], on: number): string {
  const said = [on === 0 ? 'Nothing is on.' : on === 1 ? '1 thing is on.' : `${on} things are on.`];
  const locks = parts.filter((p) => p.kind === 'lock');
  const lockOf = (p: Said): Value | undefined => stateOf(p.state, 'lock')?.value;
  const open = locks.find((p) => lockOf(p) === 'jammed') ?? locks.find((p) => lockOf(p) === 'unlocked');
  const door = open ?? locks.find((p) => lockOf(p) === 'locked');
  if (door !== undefined) said.push(`${thing(door.name, door.kind)} is ${lockOf(door) as string}.`);
  const silent = parts.filter((p) => p.reach === 'no_answer');
  const [first] = silent;
  if (first !== undefined)
    said.push(
      silent.length === 1 ? `${first.name} does not answer.` : `${silent.length} things do not answer.`,
    );
  else {
    const warm = parts.flatMap((p) => {
      const v = (stateOf(p.state, 'sensor')?.value as { temperature?: number } | undefined)?.temperature;
      return v === undefined ? [] : [{ v, isHeating: p.kind === 'thermostat' }];
    });
    const inside = warm.find((w) => w.isHeating) ?? warm[0];
    if (inside !== undefined) said.push(`${degrees(inside.v)} inside.`);
  }
  return said.join(' ');
}
export const heard = (n: number): string => `I can hear ${n === 1 ? '1 thing' : `${n} things`} at home.`;

/** What is known of the signs of makers, by their name in `signs.json`. */
const MAKERS: Readonly<Record<string, string>> = {
  ...{
    hue: 'A Hue bridge',
    shelly: 'A Shelly device',
    home_assistant: 'A Home Assistant',
    wled: 'A WLED lamp',
  },
  ...{ nanoleaf: 'A Nanoleaf light', esphome: 'An ESPHome device', sonos: 'A Sonos speaker' },
  ...{ lutron: 'A Lutron bridge', miio: 'A Xiaomi device', root_device: 'A device on your network' },
};
/** What a thing that was heard is, and how it can be added. Its own words stand in quotation marks at most. */
export function says(c: Candidate): string {
  if (c.sign === 'matter_new') return 'speaks Matter, and is ready to be added with its code';
  if (c.sign === 'matter') return 'speaks Matter, in another home app';
  const own = c.shown === '' ? '' : `, '${c.shown}'`;
  if (c.sign === 'apple_home')
    return c.isBridge === true
      ? `A bridge in Apple Home${own}. I cannot see what is behind it.`
      : `Something in Apple Home${own}. Share it from there when it speaks Matter.`;
  return `${MAKERS[c.sign] ?? 'Something at home'}${own}. I can hear it and cannot add it yet.`;
}
