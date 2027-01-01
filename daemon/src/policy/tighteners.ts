import type { Case } from './case.ts';
import type { Errand } from './errand.ts';
import { type Outward, composedIn, isWithinLimits, learnedLimit, sourceOf, typedInto } from './composed.ts';
import { isOfFew } from './calendar-limits.ts';
import { disclosureOf, takesPrivate } from './disclosure.ts';
import { changesFiles, freeRule } from './free-list.ts';
import { homeDeviceOf } from './hard-blocks.ts';
import type { AccessAnswer } from './kinds.ts';
import { OWNER_PLACE, isFromOutside } from '../tools/labels.ts';
import { answerFor } from './named-sites.ts';
import { neededFacts } from './registries.ts';

/** `learned_source` and `learned_run`: which of the two limits of learned addresses is reached. `place`: one card. */
export type AddressAnswer =
  'none' | 'logged' | 'place' | 'use_search' | 'learned_source' | 'learned_run' | 'masked';
export interface Tight {
  untrusted: boolean;
  address: AddressAnswer;
  disclosure: 'none' | 'logged' | 'ask';
  /** Something private goes to somebody new. That asks wherever a permission stands that does not cover it. */
  carries: boolean;
  /** More text for a page than an untrusted context may write there by itself, and whether the owner said no to it. */
  typed: 'none' | 'logged' | 'ask' | 'refused';
  control: boolean;
  /** The bot wrote it in a talk that holds what lies around the owner, so they see it whole first (R-589, point 7). */
  place: boolean;
  outward: Outward[];
}

/** The one tool that is believed when it says so. */
const EACH_ALONE = 'web_fetch';

/** Step 7: what the labels of the context add. */
export function tightenersOf(
  c: Case,
  access: AccessAnswer | null = null,
  errand: Errand | null = null,
  mayOpenMore = false,
): Tight {
  const { labels, risks, typed } = c.a;
  const marked = labels.untrusted || labels.private;
  const address = addressOf(c, mayOpenMore);
  const types = typed !== undefined || neededFacts(c.where)?.has('typed') === true;
  // What was planned, or is worded under a signature for it, is written down like the rest and counts against no limit.
  const planned = typed?.planned === true || typed?.worded === true;
  const text = marked && types && !planned ? typedInto(c, typed) : null;
  // With private content in the context the disclosure asks already.
  // It stays with the owner and can be taken back, so (a) and (c) add nothing (R-155). Addresses and typed text do.
  const isOwn = access?.goes === 'own';
  const isFree = freeRule(c) !== null || (isOwn && access.asks === undefined && staysOwn(c) && isOfFew(c));
  // Whatever private leaves is written down, also where nobody is asked about it.
  const takes = takesPrivate(c);
  const found = disclosureOf(c);
  const disclosure = found === 'none' && takes ? 'logged' : found;
  const place = address.answer === 'place' || searchesPlace(c);
  // Whether the owner's yes for this task is there is asked in one place, before any grant is looked for (R-540).
  if (errand !== null) {
    const outward = [address.outward, text === null ? null : { ...text, how: 'chosen' as const }];
    return {
      ...{ untrusted: false, control: false, carries: false, address: address.answer, place },
      ...{
        typed: text === null ? 'none' : 'logged',
        disclosure: disclosure === 'ask' ? 'logged' : disclosure,
      },
      outward: outward.filter((o) => o !== null && (o.characters > 0 || o.how === 'learned')) as Outward[],
    };
  }
  const over = text !== null && labels.untrusted && !labels.private && !isWithinLimits(c, text);
  return {
    untrusted: labels.untrusted && c.external && !isFree,
    address: address.answer,
    disclosure: (isFree || isOwn) && disclosure === 'ask' ? 'logged' : disclosure,
    carries: !isFree && !isOwn && takes,
    typed:
      planned && marked ? 'logged' : !over ? 'none' : answerFor(c, text.origin) === 'no' ? 'refused' : 'ask',
    control: risks.includes('unclassified_control'),
    place,
    outward: [address.outward, text].filter(
      (o) => o !== null && (o.characters > 0 || o.how === 'learned'),
    ) as Outward[],
  };
}

/**
 * Whether the labels say nothing against an act on the owner's own things that can be undone (R-535). Text that a bot read
 * in the opened folders is no text from outside for files there; after any other, what somebody runs still asks.
 */
const staysOwn = ({ a }: Case): boolean =>
  a.keepsEarlier === true && (!changesFiles(a) || a.starts === undefined || !isFromOutside(a.labels));

const isAroundOwner = ({ a }: Case): boolean => a.labels.privateSources.includes(OWNER_PLACE);
/** A search with a street from around the owner that they did not write. */
const searchesPlace = (c: Case): boolean =>
  isAroundOwner(c) && c.a.sink?.kind === 'listed_search' && c.a.tellsPlace !== false;
/** What the owner named may be asked there, within its limits, while nothing else that is private is in the talk. */
const mayTell = (c: Case, o: Outward): boolean =>
  o.how === 'named' && c.a.labels.privateSources.every((s) => s === OWNER_PLACE) && isWithinLimits(c, o);

/** Rule 7 (b): an address that the model wrote, or the choice among many, can carry out what it read. */
function addressOf(c: Case, mayOpenMore: boolean): { answer: AddressAnswer; outward: Outward | null } {
  const { address, eachAddress, labels, sink } = c.a;
  // It goes to a device of the owner's own, and they have the whole address on the sheet.
  if (homeDeviceOf(c.a) !== null) return { answer: 'none', outward: null };
  // Several addresses in one call: the tool has each of them judged alone, and opens none without it (L16 rule 17).
  if (address === undefined && eachAddress === true && c.where.tool === EACH_ALONE && sink === undefined)
    return { answer: 'none', outward: null };
  const goes = sink?.kind === 'listed_reader' || neededFacts(c.where)?.has('address') === true;
  if (address === undefined && !goes) return { answer: 'none', outward: null };
  if (address?.masked === true) return { answer: 'masked', outward: null };
  if (!labels.untrusted && !labels.private) return { answer: 'none', outward: null };

  const composed = composedIn(c, address);
  const isTold = address?.unchanged === true || (composed.characters === 0 && composed.how !== 'made_up');
  if (!isTold && isAroundOwner(c))
    return { answer: mayTell(c, composed) ? 'logged' : 'place', outward: composed };
  if (!labels.untrusted) return { answer: isTold ? 'none' : 'logged', outward: isTold ? null : composed };
  if (labels.private) {
    if (!isTold) return { answer: 'use_search', outward: composed };
    if (composed.how === 'named') return { answer: 'none', outward: null };
    const learnedFrom = sourceOf(address);
    const limit = mayOpenMore ? null : learnedLimit(c, learnedFrom);
    const learned: Outward = { ...composed, how: 'learned', characters: 0, learnedFrom };
    return { answer: limit === null ? 'logged' : `learned_${limit}`, outward: learned };
  }
  if (isTold) return { answer: 'none', outward: null };
  return { answer: isWithinLimits(c, composed) ? 'logged' : 'use_search', outward: composed };
}
