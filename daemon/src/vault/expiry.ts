import type { DigestItem } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Section } from '../scheduler/brief.ts';
import { vaultTalk } from './visibility.ts';

/**
 * Whether the vault tells of a paper or a card that runs out (L84, rule 27). On since 2027-01-01 by the owner's
 * decision. Still owed: a made-up card and a made-up passport with near dates each stand once in the morning card on a
 * real iPhone, and not on the day after.
 */
export const VAULT_EXPIRY = { open: true };

const DAY_MS = 86_400_000;
/** So long before its day the owner hears of it (R-432): a paper takes months to replace. */
const LEAD_DAYS: Readonly<Record<string, number>> = { identity: 214, card: 30 };
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

/** The first moment after the last day, or null where the words are no date that code is sure of. */
export function endOf(words: string): number | null {
  const text = words.trim().toLowerCase();
  const said = (y: string, month: number, day?: string): number | null => {
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    if (month < 1 || month > 12) return null;
    // Without a day it is good to the end of its month.
    if (day === undefined) return Date.UTC(year, month, 1);
    const at = new Date(Date.UTC(year, month - 1, Number(day)));
    return at.getUTCMonth() === month - 1 && at.getUTCDate() === Number(day) ? at.getTime() + DAY_MS : null;
  };
  const named = (m: string): number => MONTHS.indexOf(m.slice(0, 3)) + 1;
  let m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(text);
  if (m !== null) return said(m[1]!, Number(m[2]), m[3]);
  m = /^(\d{1,2}) ?[/.-] ?(\d{4}|\d{2})$/.exec(text);
  if (m !== null) return said(m[2]!, Number(m[1]));
  m = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (m !== null) {
    const [first, second] = [Number(m[1]), Number(m[3])];
    const isDayFirst = first > 12 || (m[2] === '.' && second <= 12);
    return isDayFirst ? said(m[4]!, second, m[1]) : said(m[4]!, first, m[3]);
  }
  m = /^(?:(\d{1,2})\.? )?([a-z]{3,9})\.?(?: (\d{1,2}),?)? (\d{4})$/.exec(text);
  if (m === null || named(m[2]!) === 0) return null;
  return said(m[4]!, named(m[2]!), m[1] ?? m[3]);
}

interface Dated {
  item: string;
  title: string;
  /** As the owner has it. */
  words: string;
  end: number;
  lead: number;
  kept: number;
}
function datedIn(r: Reader, space: string): Dated[] {
  return r
    .prepare(
      `SELECT id, kind, title, json_extract(plain, '$.expiry') AS expiry, created_at FROM vault_items
       WHERE space = ? AND state = 'in_force' AND json_type(plain, '$.expiry') = 'text' ORDER BY title, id`,
    )
    .all([space])
    .flatMap((row) => {
      const [item, words] = [String(row['id']), String(row['expiry'])];
      const end = endOf(words);
      // The morning card is for every device, so what one talk alone may show is not on it.
      if (end === null || vaultTalk(r, item) !== '') return [];
      const lead = (LEAD_DAYS[String(row['kind'])] ?? 14) * DAY_MS;
      return [{ item, title: String(row['title']), words, end, lead, kept: Number(row['created_at']) }];
    });
}

/** One line when a thing comes near its day, and one when it has passed. Nothing asks (L84, rule 27). */
export function runningOut(r: Reader, space: string, now: number, since: number): Section {
  const items = datedIn(r, space).flatMap(({ item, title, words, end, lead, kept }): DigestItem[] => {
    const isOver = end <= now;
    // What was kept later than that is told in the first card after it was kept.
    const at = Math.max(isOver ? end : end - lead, kept);
    if (at <= since || at > now) return [];
    return [
      {
        ...{ id: `vault/${item}`, title, asksOwner: false, actions: [] },
        summary: isOver ? `It ran out: ${words}.` : `It runs out: ${words}.`,
        source: { kind: 'xinu', ref: `vault:${item}` },
      },
    ];
  });
  return { items, accounts: [] };
}

/** For the card with which a bot asks to use it. Empty while it is good at that moment. */
export function overAt(r: Reader, item: string, at: number): string {
  if (!VAULT_EXPIRY.open) return '';
  const row = r
    .prepare("SELECT kind, json_extract(plain, '$.expiry') AS expiry FROM vault_items WHERE id = ?")
    .get([item]);
  const words = row?.['expiry'];
  const end = typeof words === 'string' ? endOf(words) : null;
  if (end === null || end > at) return '';
  return ` ${row?.['kind'] === 'card' ? 'The card' : 'It'} ran out: ${String(words)}.`;
}
