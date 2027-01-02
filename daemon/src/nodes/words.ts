import type { NodeLentNow } from '@xinu/proto';
import { outsideName } from '../policy/outside-name.ts';

const BACK = 'It helps again by itself as soon as it is back.';
export const isAway = `I cannot reach it now. ${BACK}`;
export const MAY_NOTHING = 'It is there, and may do nothing yet.';
export const MAY_BE_LENT = 'It is there. A bot uses it only for work that you order.';
export const HOUSE_OFF = 'It is there. On that Mac the switch for the house is off.';
export const NO_NETWORK_YET = 'It is there, and does not know yet in which network it is.';
export const isThere = (house: string): string =>
  `It is there, and the things of "${outsideName(house)}" can be used.`;
export const isElsewhere = (house: string): string =>
  `It is not in "${outsideName(house)}" now, so nothing there can be used through it.`;
export const isLent = ({ bot, what, held }: NodeLentNow): string =>
  held
    ? `Somebody is at it, so ${outsideName(bot)} stands still there.`
    : `${outsideName(bot)} uses ${what} there now.`;
