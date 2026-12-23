import type { Case } from './case.ts';
import { disclosureOf } from './disclosure.ts';

/** The longest query string of an address that the model composed on a site it was given (07, section 11). */
const MAX_QUERY = 128;

export type AddressAnswer = 'none' | 'logged' | 'ask' | 'use_search' | 'masked';
export interface Tight {
  untrusted: boolean;
  address: AddressAnswer;
  disclosure: 'none' | 'logged' | 'ask';
  control: boolean;
}

/** Step 7: what the labels of the context add. */
export const tightenersOf = (c: Case): Tight => ({
  untrusted: c.a.labels.untrusted && c.external,
  address: addressOf(c),
  disclosure: disclosureOf(c),
  control: c.a.risks.includes('unclassified_control'),
});

const fetches = (c: Case): boolean =>
  c.a.tool === 'web_fetch' ||
  (c.a.tool === 'browser' && c.a.operation === 'open') ||
  c.a.sink?.kind === 'listed_reader';

/** Rule 7 (b): an address that the model wrote can carry out what it read. */
function addressOf(c: Case): AddressAnswer {
  const { address, labels } = c.a;
  if (address === undefined && !fetches(c)) return 'none';
  if (address?.masked === true) return 'masked';
  if (address?.unchanged === true) return 'none';
  if (labels.untrusted && labels.private) return 'use_search';
  if (labels.private) return 'logged';
  if (!labels.untrusted) return 'none';
  return address?.siteGiven === true && queryLength(address) <= MAX_QUERY ? 'none' : 'ask';
}

/** The larger of what the tool counted and what the address holds. */
function queryLength(a: { url: string; queryLength: number }): number {
  const query = /[?#](.*)$/s.exec(a.url)?.[1] ?? '';
  return Number.isSafeInteger(a.queryLength) && a.queryLength >= 0
    ? Math.max(a.queryLength, query.length)
    : Number.POSITIVE_INFINITY;
}
