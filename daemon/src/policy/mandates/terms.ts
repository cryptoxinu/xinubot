import type { Condition, Subject, TermDraft } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { omit } from '../case.ts';
import { DISCLOSE } from '../grants.ts';

type Kind = Subject['kind'];
const PEOPLE: readonly Kind[] = [
  ...([
    'contact',
    'conversation',
    'recipients',
    'people',
    'domain',
    'contacts_group',
    'wrote_first',
  ] as const),
];
const EXACT: readonly Kind[] = ['conversation', 'recipients'];
/** The kinds of subject by which a term can cover a reason to ask (R-154). None: it is not covered yet. */
const COVERED_BY: Readonly<Record<Condition, readonly Kind[]>> = {
  automation: ['job'],
  package: ['packages'],
  first_contact: PEOPLE,
  several_people: EXACT,
  group: EXACT,
  invitation: EXACT,
  text: ['contact', 'conversation'],
  same_text: PEOPLE,
  desktop_commit: ['app'],
  bulk_trash: ['folder'],
  // What full access may move at once and in a day is asked for beyond that, each time.
  bulk_move: [],
  errand: ['errand'],
  // Its first sheet is its creation.
  new_bot: [],
  shared_calendar: ['calendar'],
};
export const canCover = (s: Subject, conditions: readonly Condition[]): boolean =>
  conditions.every((c) => COVERED_BY[c].includes(s.kind));

/** What a term has that names no number: uses in one day where others see or hear of it, and people whom one text may reach. */
const PER_DAY = 20;
const SAME_TEXT = 20;
export const numbersFor = (
  s: Subject,
  covers: readonly Condition[],
): Pick<TermDraft, 'perDay' | 'sameText'> => ({
  ...(PEOPLE.includes(s.kind) || s.kind === 'calendar' ? { perDay: PER_DAY } : {}),
  ...(covers.includes('same_text') ? { sameText: SAME_TEXT } : {}),
});
const MAX_ERRAND_SUBMITS = 1;

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

/** The term with what a sheet must state of it, or a refusal in plain words. */
export function wholeTerm(d: TermDraft): TermDraft {
  const { tool, operation, subject, covers = [], sameText, errand } = d;
  if ([tool, operation].some((x) => x === '' || x.includes('*')))
    wrong('a term names its tool and operation');
  if (!canCover(subject, covers)) wrong('a term of this kind cannot answer that reason to ask');
  if (
    'handles' in subject &&
    (subject.handles.length === 0 || new Set(subject.handles).size !== subject.handles.length)
  )
    wrong('a list of people names each of them once');
  if ((errand !== undefined) !== (subject.kind === 'errand')) wrong('an errand is named by its record');
  if (errand !== undefined && subject.kind === 'errand' && errand.digest !== subject.digest)
    wrong('the term is for another errand');
  if (errand !== undefined && errand.submits > MAX_ERRAND_SUBMITS) wrong('an errand has one last step');
  // Nobody counts what a server is told, so a number would promise what does not hold.
  if (operation === DISCLOSE && d.perDay !== undefined) wrong('what a server may be told has no number');
  if (sameText !== undefined && !covers.includes('same_text'))
    wrong('this number is for one text to many people');
  return {
    ...omit(d, 'coversTainted', 'coversDisclosure'),
    ...{ covers: [...new Set(covers)].sort(), coversTainted: d.coversTainted === true },
    coversDisclosure: d.coversDisclosure === true,
  };
}
