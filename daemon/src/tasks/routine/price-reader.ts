import type { FetchPage } from '../../tools/web/fetch-tool.ts';
import { NONE } from '../../tools/labels.ts';
import type { Robots } from '../../web/robots.ts';
import { measureOf } from '../ends/measure.ts';
import type { TaskSource } from '../schema/types.ts';
import type { SourceReader } from './class.ts';

function address(s: TaskSource): URL | null {
  if (
    s.page === undefined ||
    s.connection !== undefined ||
    s.account !== undefined ||
    s.items?.length ||
    s.tool !== undefined
  )
    return null;
  const u = URL.parse(s.page);
  return u !== null &&
    u.protocol === 'https:' &&
    u.origin === s.origin &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash
    ? u
    : null;
}

/** Only a single, exact price is evidence. Multiple offers or estimated amounts need a different reader. */
function priceOf(text: string): string | null {
  const lines = text
    .split(/\r?\n/u)
    .map((x) => x.trim())
    .filter(Boolean);
  const quoted = lines.filter((line) => /^(?:price|total)\s*:/iu.test(line));
  if (
    quoted.length &&
    lines.some(
      (line) =>
        !quoted.includes(line) && /\d/u.test(line) && (/[$€£]/u.test(line) || /\b[A-Z]{3}\b/u.test(line)),
    )
  )
    return null;
  const prices = quoted.length ? quoted : lines;
  if (prices.length !== 1) return null;
  const raw = prices[0]?.replace(/^(?:price|total)\s*:\s*/iu, '') ?? '';
  const amount = measureOf(raw, 'price');
  return amount !== null && /^[A-Z]{3}$/u.test(amount.unit) && /^[\d.,\sA-Z$€£]+$/u.test(raw) ? raw : null;
}

export const priceReader = (fetch: () => FetchPage | null, robots: () => Robots | null): SourceReader => ({
  whyNot(_r, { source }) {
    return address(source) === null || fetch() === null || robots() === null
      ? 'has no public price page here'
      : null;
  },
  async read({ bot, space, source, automation }, signal) {
    const u = address(source);
    const read = fetch();
    const permission = robots();
    const missed = { is: 'not_checked', why: 'The price could not be checked.' } as const;
    if (u === null || read === null || permission === null || automation === undefined) return missed;
    const allowed = await permission(u.origin, u.pathname);
    if (allowed === 'disallowed')
      return { is: 'not_checked', why: 'This site does not allow automated checks.' };
    if (allowed === 'unreachable') return missed;
    signal.throwIfAborted();
    const page = await read(space, u.href, { bot, slug: automation }, signal, 0);
    if (page.status !== 'ok' || page.finalUrl !== u.href || page.nextOffset !== undefined) return missed;
    const price = priceOf(page.text);
    if (price === null) return missed;
    return {
      is: 'read',
      rows: [{ id: 'Price', kind: 'row', source: source.id, fields: { price } }],
      labels: { ...NONE, spaces: [space], untrusted: true },
    };
  },
});
