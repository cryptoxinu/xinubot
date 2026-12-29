import type { JsonObject } from '@xinu/proto';
import { given } from '../parts.ts';
import { type Units, clockText, distance } from '../units.ts';
import type { Found, Looked, Wish } from './finder.ts';
import { type OpenNow, type Span, openAt, rulesOf } from './hours.ts';
import { KINDS, emojiOf } from './kinds.ts';
import { zonesOf } from './zones.ts';

export interface Shown extends Found {
  open: OpenNow;
}

/** From a place that is known to a kilometre nothing is 350 m away. */
const awayText = ({ km, isRough }: Found, u: Units): string | null =>
  km === undefined
    ? null
    : isRough !== true
      ? distance(km, u)
      : km < 1
        ? `within about ${distance(1, u)}`
        : `about ${distance(Math.round(km), u)}`;

const WHY: Readonly<Record<NonNullable<OpenNow['why']>, string>> = {
  holiday: 'That day is a holiday in many places, and these are the usual hours',
  not_understood: 'The hours are shown as they are written there',
  no_hours: 'The source has no opening hours for it',
  zone: 'It is not certain which time zone it lies in',
};

/**
 * How a place stands at `now` by the clock of the place itself. `zone`: where the owner is, for a place right beside him.
 * With more than one zone it says only what is true in each.
 */
export function openNow(p: Found, now: number | string, zone?: string): OpenNow {
  if (p.hours === undefined) return { state: 'unknown', why: 'no_hours', today: [] };
  const rules = rulesOf(p.hours);
  if (rules === null) return { state: 'unknown', why: 'not_understood', today: [] };
  const zones = zonesOf(p.country, p.state);
  const own = zone !== undefined && (zones.length === 0 || zones.includes(zone)) ? [zone] : zones;
  const times =
    typeof now === 'string'
      ? [Temporal.PlainDateTime.from(now)]
      : own.map((z) => Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(z).toPlainDateTime());
  const [first, ...others] = [...new Map(times.map((t) => [t.toString(), t])).values()].map((t) =>
    openAt(rules, t),
  );
  if (first === undefined) return { state: 'unknown', why: 'zone', today: [] };
  const isSame = others.every((o) => JSON.stringify(o) === JSON.stringify(first));
  return isSame ? first : { state: 'unknown', why: 'zone', today: [] };
}

/** What is known to be closed comes last; else the nearest first. */
export function inOrder(all: readonly Shown[]): Shown[] {
  const isClosed = (s: Shown): number => Number(s.open.state === 'closed');
  return all.toSorted((a, b) => isClosed(a) - isClosed(b) || (a.km ?? 0) - (b.km ?? 0));
}

const spanText = ([from, to]: Span, u: Units): string =>
  from === 0 && to === 1440 ? 'all day' : `${clockText(from, u)} to ${clockText(to, u)}`;
const dayWord = (inDays: number): string =>
  inDays <= 0 ? '' : inDays === 1 ? 'tomorrow ' : `in ${inDays} days `;

/** "until 18:00", "opens tomorrow 08:00". */
function nextText(o: OpenNow, u: Units): string | null {
  if (o.until === 'always') return 'all day and night';
  if (o.until !== undefined) return `until ${clockText(o.until.minutes, u)}`;
  if (o.opens !== undefined) return `opens ${dayWord(o.opens.inDays)}${clockText(o.opens.minutes, u)}`;
  return null;
}
const STATE = { open: 'Open', closed: 'Closed', unknown: 'Not known' } as const;

/** One place for the model. It says "open" only where code has worked it out. */
export function placeFacts(s: Shown, u: Units): JsonObject {
  const { open } = s;
  return given({
    ...{ name: s.name, address: s.address, away: awayText(s, u) },
    ...{ open: open.state, next: nextText(open, u), why: open.why === undefined ? null : WHY[open.why] },
    today: open.today.length === 0 ? null : open.today.map((x) => spanText(x, u)).join(', '),
    ...{ hours: s.hours, phone: s.phone, website: s.website, country: s.country },
  });
}

/** What the source lacks stands on the place's own page, and the model reads it there with the tool for pages. */
export const LOOK_AT_PAGE =
  'The source has no hours that can be used. Read them on its website with web_fetch, or say that they are not known. Never guess them.';

export function placesView(o: {
  wish: Wish;
  looked: Looked;
  shown: readonly Shown[];
  units: Units;
  credit: string;
  /** Whether another time than now was asked for. */
  isLater: boolean;
}): JsonObject {
  const { wish, looked, shown, units: u, credit, isLater } = o;
  const foot = {
    ...{ type: 'text', id: 'source' },
    text: `${credit}. Hours can differ on public holidays.`,
  };
  const [first] = shown;
  if (first !== undefined && shown.length === 1)
    return oneView(first, u, isLater ? 'Open then' : 'Open now', foot);
  const what = wish.name ?? (wish.kind === undefined ? 'Places' : KINDS[wish.kind].many);
  const where = looked.around ?? (wish.near === undefined ? undefined : 'you');
  return {
    ...{ title: `${what}${where === undefined ? '' : ` near ${where}`}`.slice(0, 80), lead: 'places' },
    blocks: [
      {
        ...{ type: 'list', id: 'places', lead: 'emoji' },
        rows: shown.map((s, i) => {
          const next = nextText(s.open, u);
          return {
            ...{ id: `p${i + 1}`, emoji: emojiOf(s.tag), title: s.name.slice(0, 200) },
            detail: [s.address, awayText(s, u) ?? ''].filter((x) => x !== '').join(' · '),
            end: s.open.state === 'unknown' ? 'Hours not known' : STATE[s.open.state],
            ...(next === null ? {} : { endNote: next }),
          };
        }),
      },
      foot,
    ],
  };
}
function oneView(s: Shown, u: Units, label: string, foot: JsonObject): JsonObject {
  const { open } = s;
  const today = open.today.map((x) => spanText(x, u)).join(', ');
  const away = awayText(s, u);
  const rows = [
    ...(today === '' ? [] : [{ id: 'today', title: 'Usual hours that day', end: today }]),
    ...(s.hours === undefined || open.why !== 'not_understood'
      ? []
      : [{ id: 'hours', title: 'Hours', detail: s.hours }]),
    ...(s.address === '' ? [] : [{ id: 'address', title: 'Address', detail: s.address }]),
    ...(away === null ? [] : [{ id: 'away', title: 'Away', end: away }]),
    ...(s.phone === undefined ? [] : [{ id: 'phone', title: 'Phone', end: s.phone }]),
  ];
  const note = nextText(open, u) ?? (open.why === undefined ? null : WHY[open.why]);
  return {
    ...{ title: s.name.slice(0, 80), lead: 'state' },
    blocks: [
      {
        ...{ type: 'stat', id: 'state', label, value: STATE[open.state] },
        ...(note === null ? {} : { note }),
      },
      ...(rows.length === 0 ? [] : [{ type: 'list', id: 'facts', rows }]),
      foot,
    ],
  };
}
