/** A time that a text names, as far as it names it. */
export interface Time {
  /** A month or a year without its number is any of them: "monthly revenue", "our annual revenue". */
  kind: 'day' | 'month' | 'quarter' | 'half' | 'year' | 'unclear';
  year?: number;
  /** Of a month, a quarter or a half. Of a day its month. */
  n?: number;
  day?: number;
  /** "as of November" says how new something is, and not for which time it holds. */
  asOf?: true;
  relative?: true;
  /** Days and weeks: people meet in them, and hardly ever count money by them. */
  short?: true;
  from: number;
  to: number;
}
type Said = Omit<Time, 'from' | 'to'>;
type Span = 'month' | 'quarter' | 'half' | 'year';
interface Phrase {
  form: RegExp;
  /** `today`: undefined where nobody can tell it. */
  read: (m: RegExpMatchArray, today: string | undefined) => Said;
}

const UNCLEAR: Said = { kind: 'unclear' };
const MONTHS_IN: Readonly<Record<Span, number>> = { month: 1, quarter: 3, half: 6, year: 12 };
/** English and German in one list: a mail to a German investor says "Q4" and "last month" as well. */
const LONG =
  'months?|monat(?:s|en?|es)?|quarters?|quartal(?:s|en?|es)?|half[ -]years?|halbjahr(?:s|en?|es)?|years?|jahr(?:en?|es)?';
const SHORT = 'days?|tage?[ns]?|weeks?|wochen?';
const ONE =
  'month|monat(?:s|es)?|quarter|quartal(?:s|es)?|half(?:[ -]year)?|halbjahr(?:s|es)?|year|jahr(?:es)?';
const NUMBERS: readonly string[] = [
  'a|an|one|eine?[mnrs]?',
  ...['two|zwei', 'three|drei', 'four|vier', 'five|fünf', 'six|sechs', 'seven|sieben', 'eight|acht'],
  ...['nine|neun', 'ten|zehn', 'eleven|elf', 'twelve|zwölf'],
];
const VAGUE =
  '(?:an?\\s+)?(?:few|couple(?:\\s+of)?)|several|some|many|half\\s+an?|ein\\s+paar|einigen?|wenigen?|mehreren?|einem\\s+halben';
const COUNT = `${NUMBERS.join('|')}|\\d{1,3}|(?:eighteen|achtzehn|twenty-four|vierundzwanzig)`;
const AROUND =
  '(?:about|around|almost|nearly|over|more\\s+than|less\\s+than|some|roughly|ca\\.|etwa|rund|fast|über|mehr\\s+als|gut|knapp)';

const whole = (form: string): RegExp => new RegExp(`(?<!\\p{L}|\\d|\\d[.,])(?:${form})(?!\\p{L})`, 'giu');
const spanOf = (word: string): Span | null =>
  /^mo/iu.test(word)
    ? 'month'
    : /^qu/iu.test(word)
      ? 'quarter'
      : /^ha/iu.test(word)
        ? 'half'
        : /^(?:ye|ja)/iu.test(word)
          ? 'year'
          : null;
/** The whole calendar period that lies so many of its kind from today. */
function periodAt(kind: Span, offset: number, today: string | undefined): Said {
  if (today === undefined) return UNCLEAR;
  const d = Temporal.PlainDate.from(today).add({ months: MONTHS_IN[kind] * offset });
  const n = kind === 'year' ? {} : { n: Math.ceil(d.month / MONTHS_IN[kind]) };
  return { kind, year: d.year, ...n, relative: true };
}
/** A phrase of days or weeks stays open as well, but it often dates a call and no figure. */
const openIn = (unit: string): Said => (spanOf(unit) === null ? { ...UNCLEAR, short: true } : UNCLEAR);

const LAST = 'last|previous|prior|letzte[nrsm]?|vorige[nrsm]?|vergangene[nrsm]?';
const NEXT = 'next|coming|nächste[nrsm]?|kommende[nrsm]?';
const THIS = 'this|current|diese[nrsm]?|laufende[nrsm]?|aktuelle[nrsm]?';
/** Which period these mean hangs on what was said before, or they roll with the day. */
const LOOSE = 'past|recent|rolling|trailing|final|closing|opening|following|folgende[nrsm]?';
const MANY = `${LAST}|${NEXT}|${LOOSE}|first|erste[nrsm]?|these|those|diese[nr]?`;

/** In this order: the longer phrase before the shorter one that stands in it. */
export const PHRASES: readonly Phrase[] = [
  // -- Those that nobody can hold against one period
  {
    form: whole(
      [
        '(?:year|month|quarter|week)[ -]to[ -]date|[ymqw]td|[tln]tm',
        `(?:the\\s+)?same\\s+(?:month|quarter|half|period|time)\\s+(?:of\\s+)?(?:the\\s+)?(?:last|previous|prior)\\s+year|same\\s+(?:month|quarter|half|period)`,
        '(?:gleichen|selben)\\s+(?:monat|quartal|zeitraum|halbjahr)(?:\\s+des\\s+vorjahres)?|vorjahres\\p{L}+',
        `(?:over|within|throughout|across|innerhalb|binnen|über)\\s+(?:the|our|des|den|das|die)\\s+(?:${LAST})\\s+(?:${ONE})`,
        `(?:${LAST}|${NEXT}|${THIS}|${LOOSE})\\s+(?:fiscal|financial)\\s+(?:${ONE})`,
      ].join('|'),
    ),
    read: () => UNCLEAR,
  },
  // -- "Two months ago", "vor zwei Monaten"
  {
    form: whole(
      `(?<about>${AROUND}\\s+)?(?:(?<n>${COUNT}|${VAGUE})\\s+(?<unit>${LONG}|${SHORT})\\s+(?:ago|back)|vor\\s+(?<about2>${AROUND}\\s+)?(?<n2>${COUNT}|${VAGUE})\\s+(?<unit2>${LONG}|${SHORT}))`,
    ),
    read: ({ groups: g = {} }, today) => {
      const unit = g['unit'] ?? g['unit2'] ?? '';
      const span = spanOf(unit);
      const n = countOf(g['n'] ?? g['n2'] ?? '');
      // "A year ago" is the same month of the year before as often as it is that whole year.
      if (span === null || span === 'year' || n === null || (g['about'] ?? g['about2']) !== undefined)
        return openIn(unit);
      return periodAt(span, -n, today);
    },
  },
  // -- "The month before last", "im vorletzten Monat"
  {
    form: whole(`(?<unit>${ONE})\\s+before\\s+last|vorletzte[nrsm]?\\s+(?<unit2>${ONE})`),
    read: ({ groups: g = {} }, today) =>
      periodAt(spanOf(g['unit'] ?? g['unit2'] ?? '') ?? 'month', -2, today),
  },
  // -- "Over the last two quarters", "in den ersten neun Monaten", "two months earlier"
  {
    form: whole(
      [
        `(?:${COUNT}|${VAGUE}|the|im|ein)\\s+(?<unit>${LONG}|${SHORT})\\s+(?:earlier|later|before|prior|after|previously|davor|zuvor|danach|darauf|später|früher)`,
        `(?:${MANY})\\s+(?:${COUNT}|${VAGUE})[\\s-]+(?<unit2>${LONG}|${SHORT})`,
      ].join('|'),
    ),
    read: ({ groups: g = {} }) => openIn(g['unit'] ?? g['unit2'] ?? ''),
  },
  // -- "This month", "im letzten Quartal": only whole calendar periods have a definite meaning
  {
    form: whole('(?<day>today|yesterday|tomorrow|heute|gestern|(?<!guten\\s)morgen)'),
    read: ({ groups: g = {} }, today) => {
      if (today === undefined) return UNCLEAR;
      const day = g['day'] ?? '';
      const days = /^(?:yes|ges)/iu.test(day) ? -1 : /^(?:tom|mor)/iu.test(day) ? 1 : 0;
      const d = Temporal.PlainDate.from(today).add({ days });
      return { kind: 'day', year: d.year, n: d.month, day: d.day, relative: true, short: true };
    },
  },
  {
    form: whole(
      `(?:(?<last>${LAST})|(?<next>${NEXT})|(?<now>${THIS})|${LOOSE})\\s+(?:(?:full|calendar|volle[nrsm]?)\\s+)?(?<unit>${ONE}|week|woche)`,
    ),
    read: ({ groups: g = {} }, today) => {
      const span = spanOf(g['unit'] ?? '');
      const isKnown = (g['last'] ?? g['next'] ?? g['now']) !== undefined;
      if (span === null || !isKnown) return openIn(g['unit'] ?? '');
      return periodAt(span, g['last'] !== undefined ? -1 : g['next'] !== undefined ? 1 : 0, today);
    },
  },
  {
    form: whole('vor(?<unit>monat|quartal|jahr)(?:s|es)?'),
    read: ({ groups: g = {} }, today) => periodAt(spanOf(g['unit'] ?? '') ?? 'month', -1, today),
  },
];

function countOf(word: string): number | null {
  if (/^\d+$/.test(word)) return Number(word);
  const at = NUMBERS.findIndex((n) => new RegExp(`^(?:${n})$`, 'iu').test(word));
  return at < 0 ? null : at + 1;
}

/** "Our annual report" and "a three-year plan" are papers. */
const PAPER =
  '(?![\\s-]+(?:reports?|reviews?|letters?|updates?|calls?|meetings?|plans?|newsletters?|budgets?|contracts?|bericht\\p{L}*|vertr\\p{L}+|termin\\p{L}*))';
const DAILY = 'daily|weekly|hourly|täglich\\p{L}*|wöchentlich\\p{L}*|stündlich\\p{L}*';
const WEEKDAY =
  '(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|sonnabends?|weekends?|wochenende';

/**
 * What is left of the time in a text once everything above and each date has been read. These words stay where they are,
 * as they may be the unit of a figure too. Whatever is not one whole period is unclear (rule 31).
 */
export const LEFT: readonly Phrase[] = [
  {
    form: whole(`(?:annual(?:ly)?|yearly|jährlich\\p{L}*)${PAPER}`),
    read: () => ({ kind: 'year' }),
  },
  { form: whole(`(?:quarterly|vierteljährlich\\p{L}*)${PAPER}`), read: () => ({ kind: 'quarter' }) },
  {
    form: whole(`(?:half-yearly|semi-?annual(?:ly)?|halbjährlich\\p{L}*)${PAPER}`),
    read: () => ({ kind: 'half' }),
  },
  { form: whole(`(?:monthly|monatlich\\p{L}*)${PAPER}`), read: () => ({ kind: 'month' }) },
  { form: whole('p\\.\\s?a(?=\\.)'), read: () => ({ kind: 'year' }) },
  { form: whole(`(?:${DAILY})${PAPER}`), read: () => UNCLEAR },
  { form: whole('(?:per|an?|each|every|pro|je)\\s+(?:day|week|hour|tag|woche|stunde)'), read: () => UNCLEAR },
  {
    form: whole(
      [
        '(?<!up[ -])to[ -]date|so\\s+far|bislang|bisher(?:ig\\p{L}*)?',
        'annuali[sz]ed|run[ -]rate|hochgerechnet\\p{L}*|cumulative(?:ly)?|kumuliert\\p{L}*|all[ -]time|lifetime',
        'back\\s+then|at\\s+(?:that|the)\\s+time(?!\\s+of\\s+writing)|in\\s+those\\s+days|in\\s+the\\s+past',
        'damals|seinerzeit|formerly|previously|früher',
        '(?:since|from)\\s+(?:the\\s+|our\\s+)?(?:launch|inception|start|beginning|founding)',
        'seit\\s+(?:der\\s+|dem\\s+|unserer\\s+)?(?:gründung|start|beginn|anfang)',
        '(?:in|last|this|next|over|since|by)\\s+(?:the\\s+)?(?:(?:early|late)\\s+)?(?:spring|summer|autumn|fall|winter)',
        '(?:im|letzten|diesen|seit|vor|nach)\\s+(?:dem\\s+)?(?:frühjahr|frühling|sommer|herbst|winter)',
        '(?:at|before|after|since|over|by|until|around|zu|vor|nach|seit|an|über|bis)\\s+(?:christmas|easter|weihnachten|ostern)',
        'decades?|jahrzehnt\\p{L}*|seit\\s+jahresbeginn',
        // Is "Q4 25" a quarter of 2025, or 25 of something?
        '(?:[qh][1-4])\\s\\d\\d(?![\\d%]|[.,]\\d)',
      ].join('|'),
    ),
    read: () => UNCLEAR,
  },
  { form: whole(WEEKDAY), read: () => ({ ...UNCLEAR, short: true }) },
  {
    form: whole(
      `(?:over|within|during|for|in|über|während|innerhalb|binnen|für)\\s+(?:the\\s+|den\\s+|der\\s+)?(?:${COUNT}|${VAGUE})[\\s-]+(?<unit>${LONG}|${SHORT})(?!\\s+of\\s)${PAPER}`,
    ),
    read: ({ groups: g = {} }) => openIn(g['unit'] ?? ''),
  },
  {
    // "A quarter of our customers" is a share of them.
    form: whole(
      `(?<fiscal>fiscal(?:\\s+(?:year|quarter|half))?|financial\\s+(?:year|quarter|half)|(?:geschäfts|fiskal|wirtschafts)jahr(?:en?|es)?)|(?<unit>${LONG}|weeks?|wochen?|(?:jahr|quartal|monat)(?:es|s)(?:ende|anfang|beginn)s?)(?:[ -]end)?(?!\\s+of\\s+(?:our|the|all|its|their|your|an?)\\s)${PAPER}`,
    ),
    read: ({ groups: g = {} }) => {
      const unit = g['unit'];
      if (unit === undefined) return UNCLEAR;
      const span = spanOf(unit);
      const isOne = new RegExp(`^(?:${ONE}|(?:jahres|quartals|monats)ende)$`, 'iu').test(unit);
      return span === null || !isOne ? openIn(unit) : { kind: span };
    },
  },
];

/** "Since November", "early 2026": a part of the time behind it, or more than that. */
const BEFORE =
  /(?<!\p{L})(?:(?<part>since|seit|before|after|nach|vor|early|late|mid|middle|beginning|start|anfang|beginn|mitte|earlier|later|following)|(?<until>until|till|through|bis|(?<!(?:compared|relative|similar|equal)\s)to))[\s-]+(?:(?:in|of|on|the|den|dem|der|des|vom|zum|im)\s+){0,2}$/iu;
export function isPartOf(text: string, time: Time): boolean {
  const g = BEFORE.exec(text.slice(Math.max(0, time.from - 40), time.from))?.groups;
  // "Until the end of November" says how new it is.
  return g !== undefined && (g['part'] !== undefined || time.asOf !== true);
}
/** "November was 3.9, and the previous month 3.5": that is October, whatever today is. */
export const isPrevious = (said: string): boolean =>
  /^(?:previous|prior|vorige|vor(?:monat|quartal|jahr))/iu.test(said);
