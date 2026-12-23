import type { Case } from './case.ts';
import { type Outward, composedIn, isWithinLimits, typedInto } from './composed.ts';
import { disclosureOf } from './disclosure.ts';

export type AddressAnswer = 'none' | 'logged' | 'use_search' | 'masked';
export interface Tight {
  untrusted: boolean;
  address: AddressAnswer;
  disclosure: 'none' | 'logged' | 'ask';
  /** More text for a page than an untrusted context may write there by itself. */
  typed: boolean;
  control: boolean;
  outward: Outward[];
}

/** Step 7: what the labels of the context add. */
export function tightenersOf(c: Case): Tight {
  const { labels, risks, typed } = c.a;
  const marked = labels.untrusted || labels.private;
  const address = addressOf(c);
  const text = marked && typed !== undefined ? typedInto(c, typed) : null;
  return {
    untrusted: labels.untrusted && c.external,
    address: address.answer,
    disclosure: disclosureOf(c),
    // With private content in the context the disclosure asks already.
    typed: text !== null && labels.untrusted && !labels.private && !isWithinLimits(c, text),
    control: risks.includes('unclassified_control'),
    outward: [address.outward, text].filter((o) => o !== null).filter((o) => o.characters > 0),
  };
}

const fetches = (c: Case): boolean =>
  c.a.tool === 'web_fetch' ||
  (c.a.tool === 'browser' && c.a.operation === 'open') ||
  c.a.sink?.kind === 'listed_reader';

/** Rule 7 (b): an address that the model wrote can carry out what it read. */
function addressOf(c: Case): { answer: AddressAnswer; outward: Outward | null } {
  const { address, labels } = c.a;
  if (address === undefined && !fetches(c)) return { answer: 'none', outward: null };
  if (address?.masked === true) return { answer: 'masked', outward: null };
  if (address?.unchanged === true || (!labels.untrusted && !labels.private))
    return { answer: 'none', outward: null };
  const outward = composedIn(c, address);
  const fits = !labels.untrusted || (!labels.private && isWithinLimits(c, outward));
  return { answer: fits ? 'logged' : 'use_search', outward };
}
