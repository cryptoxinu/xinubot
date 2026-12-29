import type { TaskJson, TaskSource } from '../schema/types.ts';
import type { ResultRow } from '../ends/rows.ts';
import type { PageLine, PageRow } from '../lookup/page.ts';
import { siteKey } from '../../policy/named-sites.ts';
import { measureOf } from '../ends/measure.ts';
import {
  type Money,
  type PointsUnit,
  besidePoints,
  moneyIn,
  pointsIn,
  shownMoney,
  shownPoints,
  unitIn,
} from './money.ts';

export type Taxes = 'in' | 'before' | 'unknown';
/** One row of a comparison, as code read it (R-380). */
export interface Offer {
  id: string;
  runId: string;
  /** The id of its place in the task. */
  source: string;
  account: string | null;
  seenAt: number;
  /** What is compared: flights with flights, cars with cars. */
  kind: string;
  /** Every value as the page says it. */
  fields: Record<string, string>;
  total?: Money & { taxes: Taxes };
  points?: number;
  /** What comes to the points in money. */
  cash?: Money;
  /** Whether the place took the owner's code. */
  code?: 'yes' | 'no' | 'unknown';
  /** At the source's own origin, and nowhere else. */
  link?: string;
  /** The page as it was. */
  capture?: string;
  freshUntil: number;
}
/** The names of the cells that code reads as figures. Any other one is shown as the page has it. */
export const TOTAL = 'total';
export const POINTS = 'points';
export const CASH = 'cash';

/** Said of the taxes, in a list that is reviewed. "Not included" holds "included", so what comes later is asked first. */
const BEFORE_TAX =
  /(?:before|excl\p{L}*\.?|plus|without|\+|not incl\p{L}*\.?|zzgl\.?|ohne|hors|más|sin)\s+(?:all |any |local )?(?:taxes|tax|vat|mwst|steuern?|taxes?|tva|impuestos|iva)(?!\p{L})|(?<!\p{L})(?:taxes|tax|vat)(?: and fees)? (?:not included|excluded|extra|come on top|are added|added later)/iu;
const WITH_TAX =
  /(?:incl\p{L}*\.?|with|after|inkl\.?|mit|dont|avec|con)\s+(?:all |any |local )?(?:taxes|tax|vat|mwst|steuern?|tva|impuestos|iva)(?!\p{L})|(?<!\p{L})(?:taxes|tax|vat)(?: and fees)? (?:are )?included|(?<!\p{L})(?:ttc|taxes incluses|impuestos incluidos)(?!\p{L})/iu;
function taxesIn(lines: readonly PageLine[]): Taxes | null {
  const said = lines.map((l) => l.said);
  const isBefore = said.some((s) => BEFORE_TAX.test(s));
  const isWith = said.some((s) => !BEFORE_TAX.test(s) && WITH_TAX.test(s));
  return isBefore && isWith ? 'unknown' : isBefore ? 'before' : isWith ? 'in' : null;
}
/** What the row says of the taxes counts, and else what stands once for the whole page. */
export const taxesOf = (row: readonly PageLine[], rest: readonly PageLine[]): Taxes =>
  taxesIn(row) ?? taxesIn(rest) ?? 'unknown';

const MINUTE = 60_000;
const FRESH: readonly [RegExp, number][] = [
  [/fare|flight|award|seat|train/i, 30 * MINUTE],
  [/car|rental|hire/i, 120 * MINUTE],
];
const OTHER_MS = 24 * 60 * MINUTE;
/** So long a row answers the same question again: as the task says it in minutes, else by what is compared. */
export const freshFor = (task: Pick<TaskJson, 'result'>, kind: string): number => {
  const own = Object.entries(task.result.fresh ?? {}).find(([k]) => k.toLowerCase() === kind.toLowerCase());
  return own === undefined ? (FRESH.find(([form]) => form.test(kind))?.[1] ?? OTHER_MS) : own[1] * MINUTE;
};

const SAYS_CODE = /(?<!\p{L})(?<!(?:zip|post|area|dress) )codes?(?!\p{L})/iu;
/** The owner wants a code of theirs used there: it is kept for the place, or their words for it say so. */
export const wantsCode = ({ steps }: Pick<TaskJson, 'steps'>, s: TaskSource): boolean =>
  (s.items ?? []).length > 0 ||
  steps.some(
    ({ text, source }) =>
      SAYS_CODE.test(text) && (source === s.id || text.toLowerCase().includes(s.label.toLowerCase())),
  );

const linkIn = (lines: readonly PageLine[], page: string, origin: string): string | undefined => {
  const own = lines.flatMap(({ url }) => {
    const at = url === undefined ? null : URL.parse(url, page);
    return at?.protocol === 'https:' && siteKey(at.origin) === siteKey(origin) ? [at.href] : [];
  });
  return own[0];
};

/** What the page says of the money beside the points, as it stands there. Null: nothing comes to them. */
function cashText({ [POINTS]: points = '', [CASH]: cash }: Offer['fields']): string | null {
  const said = cash ?? besidePoints(points);
  return said === null || !/[\p{L}\d]/u.test(said) || measureOf(said)?.value === 0 ? null : said;
}
/** What the points of a row are called on its page. */
export const unitOf = (o: Pick<Offer, 'fields'>): PointsUnit => unitIn(o.fields[POINTS] ?? '');
/** Money comes to its points, and code cannot say how much: such a row is shown and ranked nowhere. */
export const hasOpenCash = (o: Pick<Offer, 'points' | 'cash' | 'fields'>): boolean =>
  o.points !== undefined && o.cash === undefined && cashText(o.fields) !== null;

export function offerOf(
  row: PageRow,
  rest: readonly PageLine[],
  at: {
    id: string;
    runId: string;
    source: TaskSource & { origin: string };
    account: string | null;
    seenAt: number;
    kind: string;
    page: string;
    freshMs: number;
    /** The owner wants a code used there (`wantsCode`). */
    wantsCode: boolean;
    capture?: string;
  },
): Offer {
  const { source, seenAt, freshMs, page, capture, wantsCode: isWanted, ...known } = at;
  const { [TOTAL]: whole, [POINTS]: points } = row.cells;
  const n = points === undefined ? null : pointsIn(points);
  const total = whole === undefined ? null : moneyIn(whole);
  // "42,000 points + 96 EUR" can stand in one place, and the money is what is left of it.
  const beside = cashText(row.cells);
  const money = beside === null || BEFORE_TAX.test(beside) ? null : moneyIn(beside);
  // With points the sum in money is no price of the whole, also where nobody can read how many they are.
  const isInPoints = n !== null || /\d/.test(points ?? '');
  const link = linkIn(row.lines, page, source.origin);
  return {
    ...{ ...known, source: source.id, seenAt, freshUntil: seenAt + freshMs, fields: row.cells },
    ...(total === null || isInPoints ? {} : { total: { ...total, taxes: taxesOf(row.lines, rest) } }),
    ...(n === null ? {} : { points: n }),
    ...(n === null || money === null ? {} : { cash: money }),
    // Codes come with L89e. Until then none is typed, so none was taken.
    ...(isWanted ? { code: 'no' as const } : {}),
    ...(link === undefined ? {} : { link }),
    ...(capture === undefined ? {} : { capture }),
  };
}

/** What a row costs, in words of code with the figures of the page. */
export function priceOf(o: Offer): string {
  if (o.points !== undefined)
    return [
      shownPoints(o.points, unitOf(o)),
      ...(o.cash !== undefined ? [shownMoney(o.cash)] : hasOpenCash(o) ? [cashText(o.fields) ?? ''] : []),
    ].join(' + ');
  if (o.total === undefined) return o.fields[POINTS] ?? o.fields[TOTAL] ?? 'not given';
  const { taxes } = o.total;
  return `${shownMoney(o.total)}${taxes === 'before' ? ' before taxes' : ''}`;
}
/** As the rules of the owner are held against it. Points are no price that a limit in money can be held against. */
export function asRow(o: Offer): ResultRow {
  const others = Object.fromEntries(Object.entries(o.fields).filter(([name]) => name !== TOTAL));
  const price = { price: priceOf(o) };
  const fields =
    o.points === undefined
      ? { ...o.fields, ...price }
      : { ...others, ...(o.cash === undefined ? {} : price) };
  return {
    ...{ id: o.id, source: o.source, kind: o.kind, fields },
    ...(o.total === undefined ? {} : { total: o.total }),
    ...(o.code === undefined ? {} : { code: o.code }),
  };
}
