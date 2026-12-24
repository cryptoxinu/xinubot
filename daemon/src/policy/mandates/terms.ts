import type { Condition, Subject, TermDraft } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { omit } from '../case.ts';

type Kind = Subject['kind'];
/** Subjects that stand for more than one place or person: only a sheet holds them, where the owner sees who is meant. */
const CLASSES: ReadonlySet<Kind> = new Set<Kind>(['people', 'domain', 'contacts_group', 'wrote_first']);
export const isClass = (s: Subject): boolean => CLASSES.has(s.kind);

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
  errand: ['errand'],
  // Its first sheet is its creation.
  new_bot: [],
};
export const canCover = (s: Subject, conditions: readonly Condition[]): boolean =>
  conditions.every((c) => COVERED_BY[c].includes(s.kind));

/** Uses in one day of a term for a class of people that names no number, and people whom one text may reach. */
export const PER_DAY = 20;
export const SAME_TEXT = 20;
const MAX_ERRAND_SUBMITS = 1;

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

/** The term with what a sheet must state of it, or a refusal in plain words. */
export function wholeTerm(d: TermDraft): TermDraft {
  const { tool, operation, subject, covers = [], perDay, sameText, errand } = d;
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
  if (sameText !== undefined && !covers.includes('same_text'))
    wrong('this number is for one text to many people');
  return {
    ...omit(d, 'coversTainted', 'coversDisclosure'),
    ...{ covers: [...new Set(covers)].sort(), coversTainted: d.coversTainted === true },
    coversDisclosure: d.coversDisclosure === true,
    ...(perDay === undefined && isClass(subject) ? { perDay: PER_DAY } : {}),
    ...(sameText === undefined && covers.includes('same_text') ? { sameText: SAME_TEXT } : {}),
  };
}
