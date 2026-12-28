import { outsideName } from '../policy/outside-name.ts';

const BACK = 'It helps again by itself as soon as it is back.';
export const isAway = `I cannot reach it now. ${BACK}`;
export const MAY_NOTHING = 'It is there, and may do nothing yet.';
export const HOUSE_OFF = 'It is there. On that Mac the switch for the house is off.';
export const NO_NETWORK_YET = 'It is there, and does not know yet in which network it is.';
export const isThere = (house: string): string =>
  `It is there, and the things of "${outsideName(house)}" can be used.`;
export const isElsewhere = (house: string): string =>
  `It is not in "${outsideName(house)}" now, so nothing there can be used through it.`;
