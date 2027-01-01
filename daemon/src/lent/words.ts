import { outsideName } from '../policy/outside-name.ts';
import type { Wish } from './loans.ts';

/** As a card calls it. */
export const calledMac = (name: string): string => `the Mac "${outsideName(name)}" of the owner`;

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** What is lent, for the owner. */
export const lentWords = (wish: Wish, app: string | null = null): string[] => [
  ...(wish.see === null
    ? []
    : [wish.see === 'screen' ? 'the whole screen' : `the program "${outsideName(app ?? wish.see.app)}"`]),
  ...(wish.folder === null ? [] : [`the folder ${plain(wish.folder)}`]),
];

/** The one sheet of a loan. All that is asked of the owner before the work begins there. */
export const lendSheet = (o: { mac: string; bot: string; wish: Wish }): string =>
  [
    `Use the Mac "${outsideName(o.mac)}" for this work: ${plain(o.wish.work)}`,
    ...(o.wish.see === null
      ? []
      : [
          `${outsideName(o.bot)} sees and uses there: ${o.wish.see === 'screen' ? 'the whole screen' : `only the program "${outsideName(o.wish.see.app)}"`}`,
        ]),
    ...(o.wish.folder === null
      ? []
      : [
          `${outsideName(o.bot)} runs commands there, only in the folder ${plain(o.wish.folder)}, without the internet`,
        ]),
    'It ends with this work. Whoever touches that Mac stops it at once, and End there or here ends it.',
  ].join('\n');

/** Before each sheet of a step, as the hands do not say in which Mac they are. */
export const inMac = (mac: string): string => `On the Mac "${outsideName(mac)}".\n`;
