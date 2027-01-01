import { outsideName } from '../../policy/outside-name.ts';

export const quoted = (name: string): string => `"${outsideName(name)}"`;

export const macIsAway = (house: string): string =>
  `I cannot reach ${quoted(house)} now, because your Mac there is away.`;
export const macIsElsewhere = (house: string): string =>
  `I cannot reach ${quoted(house)} now, because your Mac is in another network.`;
export const mayNot = (house: string): string =>
  `Your Mac may not help with ${quoted(house)} now. Allow it under Devices.`;
export const notKnownYet = (house: string): string =>
  `I cannot tell yet whether your Mac is in ${quoted(house)}.`;
export const reconnecting = (house: string): string => `Reconnecting to ${quoted(house)}.`;
export const nothingThere = (house: string): string => `No devices in ${quoted(house)} yet.`;
/** R-488 at the other Mac: macOS says no to what Xinu Host asked it for there. */
export const NOT_ALLOWED_THERE =
  'Your Mac there is not allowed to look at its home network. Allow it under Privacy, Local Network, on that Mac.';
export const heardThere = (house: string, n: number): string =>
  `I can hear ${n === 1 ? '1 thing' : `${n} things`} in ${quoted(house)}.`;

const forLong = (ms: number): string => {
  const hours = Math.round(ms / 3_600_000);
  return hours >= 1 ? `${hours} hours` : `${Math.round(ms / 60_000)} minutes`;
};
/** One sentence: why it is not done now, and until when it still will be. */
export const willDo = (house: string, ms: number, wish: string, sign: boolean): string =>
  `${wish}: I cannot reach ${quoted(house)} now, and I will ${sign ? 'ask for your signature' : 'do it'} if your Mac there is back within ${forLong(ms)}.`;
export const isBack = (house: string, line: string): string =>
  `Your Mac in ${quoted(house)} is back. ${line}`;

export const WHICH_HOUSE = 'In which house?';
export const NOT_THERE_ANY_MORE = 'That message is gone. Say it once more.';
export const notInIt = (house: string): string => `I do not find that in ${quoted(house)} any more.`;
/** In front of what was done: in which of the houses, where it is not the one of the server. */
export const inHouse = (house: string): string => `${quoted(house)}: `;
