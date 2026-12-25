import { nextLocal } from './zone.ts';

/** What the owner said that this work may take. */
export interface Said {
  micro?: number;
  /** The words may mean the price of a thing, so they can make a limit smaller and never larger. */
  onlyLess?: true;
  until?: number;
}

const DAY_MS = 24 * 60 * 60_000;
const NUMBERS: Readonly<Record<string, number>> = Object.fromEntries([
  ...'one two three four five six seven eight nine ten eleven twelve'.split(' ').map((w, i) => [w, i + 1]),
  ...'eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf'.split(' ').map((w, i) => [w, i + 1]),
  ...[
    ['a', 1],
    ['an', 1],
    ['einen', 1],
    ['eine', 1],
    ['ein', 1],
    ['fifteen', 15],
    ['twenty', 20],
    ['zwanzig', 20],
    ['thirty', 30],
    ['fifty', 50],
  ],
]) as Record<string, number>;
const WORDS = Object.keys(NUMBERS).join('|');
const FIGURE = `(?:\\d+(?:[.,]\\d{1,2})?|${WORDS})`;
const AMOUNT = `(?:(?:us)?\\$\\s?(?<a>\\d+(?:[.,]\\d{1,2})?)|(?<b>${FIGURE})\\s?(?:us[- ]?)?(?:dollars?|bucks|usd|\\$))`;
/** The words end here, or go on with this work itself: "up to 5 dollars for a chair" is the price of a chair. */
const OVER =
  '(?=\\s*(?:$|[.,;:!?)\\n]|(?:and|but|or|und|aber|oder|then|dann)\\b|(?:(?:for|on) (?:this|that|it)|dafür|dazu|hierfür)(?=\\s*(?:$|[.,;:!?)\\n]))))';
const MOST = '(?:up to|at most|no more than|not more than|a maximum of|max\\.?|maximum)';
const MOST_DE = '(?:bis zu|höchstens|maximal|nicht mehr als|max\\.?)';
const re = (s: string): RegExp => new RegExp(s, 'iu');

const TAKES = [
  re(`(?<![\\p{L}'])(?:take|use)\\s+${MOST}\\s+${AMOUNT}${OVER}`),
  re(`(?<![\\p{L}'])(?:do not|don't|don’t|never)\\s+(?:take|use)\\s+more than\\s+${AMOUNT}${OVER}`),
  re(`(?<!\\p{L})(?:nimm|verbrauche?|brauche?)\\s+${MOST_DE}\\s+${AMOUNT}${OVER}`),
];
const SPENDS = [
  re(`(?<![\\p{L}'])(?:spend|pay)\\s+${MOST}\\s+${AMOUNT}${OVER}`),
  re(`(?<![\\p{L}'])(?:do not|don't|don’t|never)\\s+(?:spend|pay)\\s+more than\\s+${AMOUNT}${OVER}`),
  re(`(?<!\\p{L})(?:gib|gebe?)\\s+${MOST_DE}\\s+${AMOUNT}(?:\\s+aus)?${OVER}`),
];

/** Before an hour or a time stands the start of a clause, or a word of going on: "a table until six" is none. */
const GOES_ON =
  "(?:work|working|go on|going on|keep going|keep at it|keep on|carry on|continue|you have|you've got|you’ve got|time|arbeite|arbeiten|mach weiter|weiter|du hast|zeit)";
const ON_IT = '(?:\\s+(?:on (?:it|this|that)|at it|with it|daran|damit|zeit|time))?';
const BEFORE = `(?:(?:^|[.,;:!?(\\n])\\s*(?:(?:and|but|und|aber)\\s+)?|(?<!\\p{L})(?:${GOES_ON}${ON_IT}|and|und)\\s+)`;
const DAY = '(?:\\s+(?<day>today|tonight|this evening|tomorrow|in the morning|heute|heute abend|morgen))?';
const CLOCK = re(
  `${BEFORE}(?:until|till|til|bis)\\s+(?:um\\s+|about\\s+|at most\\s+)?(?:(?<h>\\d{1,2})(?:[:.](?<m>[0-5]\\d))?|(?<w>${WORDS})|(?<noon>noon|midday|mittag)|(?<night>midnight|mitternacht))(?:\\s?(?<half>am|pm|a\\.m\\.|p\\.m\\.)|\\s?(?:o'clock|o’clock|uhr|h))?${DAY}${OVER}`,
);
const AT_MOST = `(?:${MOST}|${MOST_DE})`;
const LASTS = re(
  `(?:(?<!\\p{L})(?:${GOES_ON}${ON_IT}|take|nimm dir)\\s+(?:for\\s+)?(?:${AT_MOST}\\s+)?|(?:^|[.,;:!?(\\n])\\s*(?:for\\s+(?:${AT_MOST}\\s+)?|${AT_MOST}\\s+))(?<n>${FIGURE})\\s?(?<unit>hours?|hrs?|h|minutes?|mins?|stunden?|std\\.?|minuten?)(?:\\s+lang)?${OVER}`,
);

function figure(s: string | undefined): number | null {
  if (s === undefined) return null;
  const n = NUMBERS[s.toLowerCase()] ?? Number(s.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}
function amountIn(words: string, patterns: readonly RegExp[]): number | null {
  for (const p of patterns) {
    const g = p.exec(words)?.groups;
    const n = figure(g?.['a'] ?? g?.['b']);
    if (n !== null) return Math.round(n * 1_000_000);
  }
  return null;
}

function hourIn(words: string, at: number, zone: string): number | null {
  const g = CLOCK.exec(words)?.groups;
  if (g === undefined) return null;
  const minute = Number(g['m'] ?? 0);
  const named = g['noon'] !== undefined ? 12 : g['night'] !== undefined ? 0 : figure(g['h'] ?? g['w']);
  const hour = g['h'] !== undefined ? Number(g['h']) : named;
  if (hour === null || !Number.isInteger(hour) || hour > 24) return null;
  const half = g['half']?.toLowerCase().replaceAll('.', '');
  const isFixed = half !== undefined || g['noon'] !== undefined || g['night'] !== undefined || hour > 12;
  const hours = !isFixed
    ? [hour % 24, (hour + 12) % 24]
    : [half === undefined ? hour % 24 : (hour % 12) + (half === 'pm' ? 12 : 0)];
  const day = g['day']?.toLowerCase();
  const isLater = day === 'tomorrow' || day === 'in the morning' || day === 'morgen';
  if (isLater) {
    // Of an hour that could be either, tomorrow means the first one.
    const [first = 0] = hours;
    const midnight = nextLocal(at, zone, 0, 0);
    return nextLocal(midnight - 1, zone, first, minute);
  }
  return Math.min(...hours.map((h) => nextLocal(at, zone, h, minute)));
}
function lastsIn(words: string, at: number): number | null {
  const g = LASTS.exec(words)?.groups;
  const n = figure(g?.['n']);
  if (n === null) return null;
  const isMinutes = /^m/i.test(g?.['unit'] ?? '');
  return at + n * (isMinutes ? 60_000 : 60 * 60_000);
}

/**
 * The money and the time that the owner gave a task, in the words of one message of theirs (rule 15). Code alone reads
 * them. It would rather miss one than take a figure that was about something else: then the usual limits hold.
 */
export function saidLimits(words: string, at: number, zone: string): Said {
  const micro = amountIn(words, TAKES);
  const price = micro === null ? amountIn(words, SPENDS) : null;
  const until = hourIn(words, at, zone) ?? lastsIn(words, at);
  return {
    ...(micro === null ? {} : { micro }),
    ...(price === null ? {} : { micro: price, onlyLess: true }),
    ...(until === null ? {} : { until: Math.min(until, at + DAY_MS) }),
  };
}
