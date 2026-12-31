import type { PageView } from '../browser/tabs.ts';
import SERVICES from './processors.json' with { type: 'json' };

/** What a page asks for of a card, by the names that the vault has for its parts. `name` is no secret. */
export type CardPart = 'number' | 'expiry' | 'month' | 'year' | 'code' | 'name';
export interface CardField {
  origin?: string;
  is: CardPart;
  ref: string;
  isList: boolean;
  isFilled: boolean;
  /** Which way the page wants a day or a year written, by its own words. */
  hint: string;
  most: number | null;
}
/** Why code types nothing there. The owner can, in the browser. */
export type NoFields = 'none' | 'other_frame' | 'two' | 'closed' | 'incomplete';

const LISTED = SERVICES.services.flatMap((s) => s.origins);
/** Whether the fields in a frame of this origin belong to a payment service that the build names. */
export function isService(origin: string, listed: readonly string[] = LISTED): boolean {
  const url = URL.parse(origin);
  if (url?.protocol !== 'https:' || url.origin !== origin) return false;
  return listed.some((x) => {
    if (!x.startsWith('https://*.')) return x === origin;
    const under = x.slice('https://*'.length);
    return (
      url.port === '' && url.hostname.endsWith(under) && !url.hostname.slice(0, -under.length).includes('.')
    );
  });
}
/**
 * The payment service whose own page this is, as behind a payment link or an invoice, and which all its sellers share. Any
 * name under one of its hosts is its own, also one that its papers leave out. Null: as far as we know, a shop's own page.
 */
export function serviceOfPage(origin: string): string | null {
  // "stripe.com." is the same host.
  const host = (URL.parse(origin)?.hostname ?? '').replace(/\.$/, '');
  const isIts = (own: string): boolean => host === own || host.endsWith(`.${own}`);
  return SERVICES.services.find((s) => s.shared.hosts.some(isIts))?.name ?? null;
}

const BY_TOKEN: Readonly<Record<string, CardPart>> = {
  ...{ 'cc-number': 'number', 'cc-exp': 'expiry', 'cc-exp-month': 'month', 'cc-exp-year': 'year' },
  ...{ 'cc-csc': 'code', 'cc-name': 'name' },
};
const BY_WORDS: readonly [CardPart, RegExp][] = [
  ['code', /\b(?:cvc|cvv|csc|cvn|cid)\d?\b|\b(?:security|card verification|card) code\b/],
  ['month', /^(?:card )?(?:exp\w* )?(?:date )?(?:month|mm)$/],
  ['year', /^(?:card )?(?:exp\w* )?(?:date )?(?:year|yy|yyyy)$/],
  ['expiry', /\bexp(?:iry|iration|ires)?\b|\bvalid (?:thru|until|to)\b|\bmm ?yy(?:yy)?\b/],
  ['number', /\bcard ?(?:number|no|num)\b|\bcc ?num(?:ber)?\b/],
  ['name', /\bname (?:on|of) (?:the )?card\b|\bcard ?holder\b/],
];
/** A card that pays nothing here, or not from the bank. */
const OTHER_CARD = /\b(?:gift|loyalty|rewards?|member(?:ship)?|store|points|phone|birth)\b/;
/** `cardNumber` and `card-number` are two words. */
const plain = (s: string): string =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();

function partOf(token: string, words: readonly string[]): CardPart | null {
  const byToken = token
    .toLowerCase()
    .split(/\s+/)
    .flatMap((t) => BY_TOKEN[t] ?? []);
  if (byToken[0] !== undefined) return byToken[0];
  const said = words.map(plain);
  if (said.some((w) => OTHER_CARD.test(w))) return null;
  for (const w of said) for (const [is, how] of BY_WORDS) if (how.test(w)) return is;
  return null;
}

/** Where the card goes on this page, looked at now. `listed`: only a test gives its own. */
export async function cardFields(
  page: PageView,
  listed?: readonly string[],
): Promise<CardField[] | { why: NoFields }> {
  const found: (CardField & { origin: string })[] = [];
  for (const { ref, known } of page.controls()) {
    const { raw, facts } = known;
    if (raw?.ask == null || facts === null) continue;
    const { ask } = raw;
    const is = partOf(ask.token, [ask.label, ask.own, raw.name]);
    if (is === null) continue;
    const { max } = await limitOf(page, ref);
    found.push({
      ...{ is, ref, isList: raw.tag === 'select', isFilled: ask.isFilled, origin: facts.origin, most: max },
      hint: `${ask.label} ${ask.own}`.toLowerCase(),
    });
  }
  const top = page.origin;
  const isNear = await Promise.all(
    found.map(async (f) =>
      f.origin === top ? isOnTop(page, f.ref) : isService(f.origin, listed) && isNextTo(page, f.ref),
    ),
  );
  if (found.length === 0) return { why: holdsFrame(page) ? 'other_frame' : 'none' };
  if (isNear.includes(false)) return { why: 'other_frame' };
  const count = (is: CardPart): number => found.filter((f) => f.is === is).length;
  if ((['number', 'expiry', 'month', 'year', 'code', 'name'] as const).some((is) => count(is) > 1))
    return { why: 'two' };
  const hasDay = count('expiry') === 1 || (count('month') === 1 && count('year') === 1);
  if (count('number') === 0 || !hasDay) return { why: 'incomplete' };
  return found.map(({ is, ref, isList, isFilled, hint, most, origin }) => ({
    origin,
    is,
    ref,
    isList,
    isFilled,
    hint,
    most,
  }));
}
/** Some frame of another site is there, which may hold the fields that nobody could read. */
const holdsFrame = (page: PageView): boolean =>
  page.page.frames().some((f) => f !== page.page.mainFrame() && URL.parse(f.url())?.origin !== page.origin);

async function frameOf(page: PageView, ref: string): Promise<'top' | 'child' | 'deeper' | null> {
  const el = await page.page
    .getByRef(ref)
    .elementHandle({ timeout: 2000 })
    .catch(() => null);
  const frame = (await el?.ownerFrame().catch(() => null)) ?? null;
  await el?.dispose().catch(() => undefined);
  const main = page.page.mainFrame();
  if (frame === null) return null;
  return frame === main ? 'top' : frame.parentFrame() === main ? 'child' : 'deeper';
}
const isOnTop = async (page: PageView, ref: string): Promise<boolean> => (await frameOf(page, ref)) === 'top';
/** A frame in a frame could be one of the service that another site has put around its own page. */
const isNextTo = async (page: PageView, ref: string): Promise<boolean> =>
  (await frameOf(page, ref)) === 'child';

interface Dom {
  maxLength?: number;
}
async function limitOf(page: PageView, ref: string): Promise<{ max: number | null }> {
  const read = ((e: Dom) => e.maxLength ?? -1) as unknown as (e: unknown) => number;
  const max = await page.page
    .getByRef(ref)
    .evaluate(read, undefined, { timeout: 2000 })
    .catch(() => -1);
  return { max: max > 0 && max < 100 ? max : null };
}

/** The day as the vault has it: "2027-04", "04/27", "4/2027". Null for another form. */
export function dayOf(text: string): { month: string; year: string } | null {
  const [, y, m] = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(text.trim()) ?? [];
  const [, m2, y2] = /^(\d{1,2})\s*[/.\- ]\s*(\d{2}|\d{4})$/.exec(text.trim()) ?? [];
  const [month, year] = y === undefined ? [m2, y2] : [m, y];
  if (month === undefined || year === undefined || Number(month) < 1 || Number(month) > 12) return null;
  return { month: month.padStart(2, '0'), year: year.length === 2 ? `20${year}` : year };
}
const MONTHS = 'january february march april may june july august september october november december'.split(
  ' ',
);

/** What is typed into a field, or by which words its entry of a list is known. */
export function valueFor(
  f: Pick<CardField, 'is' | 'hint' | 'most' | 'isList'>,
  card: ReadonlyMap<string, string>,
): string[] | null {
  const own = (name: string): string[] | null => {
    const v = card.get(name)?.replace(name === 'number' ? /\D/g : /^\s+|\s+$/g, '');
    return v === undefined || v === '' ? null : [v];
  };
  if (f.is === 'number' || f.is === 'code' || f.is === 'name') return own(f.is);
  const day = dayOf(card.get('expiry') ?? '');
  if (day === null) return null;
  const { month, year } = day;
  const short = year.slice(2);
  if (f.is === 'month') {
    const name = MONTHS[Number(month) - 1] ?? '';
    return f.isList ? [month, String(Number(month)), name, name.slice(0, 3)] : [month];
  }
  const isLong = /yyyy/.test(f.hint) || f.most === 4 || f.most === 7;
  if (f.is === 'year') return f.isList ? [year, short] : [isLong && f.most !== 2 ? year : short];
  // Most fields write the stroke themselves, and take it when somebody types it.
  return [
    f.most === 4 ? `${month}${short}` : `${month}/${/yyyy/.test(f.hint) || f.most === 7 ? year : short}`,
  ];
}
