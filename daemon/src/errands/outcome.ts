import type { FormFacts } from '../browser/types.ts';
import type { PageMap } from './types.ts';
import { referenceIn, saysFailed, saysReceived, saysToDo, saysWentWrong } from './words.ts';

export type Said =
  | { state: 'accepted'; said: string; reference?: string }
  | { state: 'refused_by_site'; said: string }
  /** `because`: the same in words of ours alone, where `said` names what the page chose. */
  | { state: 'unconfirmed'; said: string; because?: string };

const unsure = (said: string): Said => ({ state: 'unconfirmed', said });

/** What stands on the page by documents that are on the sheet, line by line. */
export const saidOn = (facts: FormFacts, receives: readonly string[]): string[] =>
  facts.said
    .filter((d) => receives.includes(d.origin))
    .flatMap((d) => d.text.split('\n'))
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '');

/** Whoever answers so may have it all the same, or has it from another try. */
export const isOpenStatus = (status: number): boolean =>
  status >= 500 || [408, 409, 425, 429].includes(status);
/** The site has given an answer to the request, and it is a no. */
export const isRefused = ({ pressed, lastRequest }: FormFacts): boolean => {
  const status = pressed === 'seen' ? (lastRequest?.status ?? 0) : 0;
  return status >= 400 && !isOpenStatus(status);
};

/**
 * What came of the last press, from what the site said and nothing else (rule 21). Only the answer to the very request that
 * took the form along counts, and a word of receipt only when it was not there before the press. A word of failure counts
 * whenever it still stands there. `sent`: the fields of the page that was sent. Whatever is not plain is `unconfirmed`, for
 * "sent" is said only when the site has said so.
 */
export function outcomeOf(
  after: { facts: FormFacts; map: PageMap } | null,
  o: { sent: readonly string[]; receives: readonly string[]; before: readonly string[] },
): Said {
  if (after === null) return unsure('the page could not be read after the press');
  const { facts, map } = after;
  if ((facts.pressed === 'unsure' || facts.pressed === 'held') && facts.strayed !== undefined)
    return {
      state: 'unconfirmed',
      said: `the page wanted to send it to ${facts.strayed}, which is not on the sheet, and was not let`,
      because: 'the page wanted to send it to somebody who is not on the sheet, and was not let',
    };
  const isStillThere = map.fields.some((f) => o.sent.includes(f.id));
  const refusal = isStillThere ? map.errors[0]?.text : undefined;
  if (facts.pressed === 'nothing')
    return refusal === undefined
      ? unsure('the press has sent nothing that could be seen')
      : { state: 'refused_by_site', said: `the page did not let it go: ${refusal}` };
  if (facts.isRepeated === true)
    return unsure('the page sent the form more than once, and nobody can say how often the site has it');
  const status = facts.pressed === 'seen' ? facts.lastRequest?.status : undefined;
  // Before any mark on the page: whoever gave no answer, or failed, may have kept it all the same.
  if (status === undefined) return unsure('no answer of the site to the form was seen');
  if (isOpenStatus(status)) return unsure(`the site answered with an error (${status})`);
  if (isRefused(facts)) return { state: 'refused_by_site', said: `the site refused the request (${status})` };
  if (refusal !== undefined)
    return { state: 'refused_by_site', said: `the site did not take it: ${refusal}` };
  if (!o.receives.includes(facts.origin)) return unsure('the site led to another address');
  if (facts.signIn === 'form') return unsure('the site asks to sign in');
  if (map.wants !== undefined) return unsure('the site asks for something else first');
  if (map.puzzle !== 'none') return unsure('the site shows a check that only you can pass');
  if (isStillThere) return unsure('the form is still there, and nothing says that it was taken');
  if (map.errors.length > 0) return unsure('the page after it shows an error');
  const all = saidOn(facts, o.receives);
  // A number of a case beside words of failure is that of the failure.
  if (saysFailed(all.join('\n')))
    return unsure('the page after it says that something is missing or went wrong');
  if (saysToDo(all.join('\n'))) return unsure('the page after it says that the form is still to be sent');
  const text = all.filter((l) => !o.before.includes(l)).join('\n');
  const reference = referenceIn(text);
  // A number alone says nothing: a page of refusal has one too.
  if (!saysReceived(text)) return unsure('the page after it does not say that the form arrived');
  return {
    ...{ state: 'accepted', said: 'the site says that it has received the form' },
    ...(reference === null ? {} : { reference }),
  };
}

/**
 * What the site made of a page that was to lead on to the next one. `nothing`: not a word of it has left, so the same press
 * is still allowed. `taken`: it is known that it was. After everything else nothing more is sent under this signature.
 */
export type Went =
  | { is: 'nothing' }
  | { is: 'taken' }
  | { is: 'refused'; said: Extract<Said, { state: 'refused_by_site' }> }
  | { is: 'unknown' };

/** Judged by the answer to the page itself, and never by what is shown after it: a page of failure can have a form as well. */
export function wentOn(
  { facts, map }: { facts: FormFacts; map: PageMap },
  o: { sent: readonly string[]; page: number; receives: readonly string[] },
): Went {
  // One without a question is known by its number alone.
  const isStillThere =
    o.sent.length === 0
      ? map.fields.length === 0 && map.page === o.page
      : map.fields.some((f) => o.sent.includes(f.id));
  if (facts.pressed === 'nothing') return { is: isStillThere ? 'nothing' : 'taken' };
  const status = facts.pressed === 'seen' ? facts.lastRequest?.status : undefined;
  if (status === undefined || isOpenStatus(status)) return { is: 'unknown' };
  const refused = (said: string): Went => ({ is: 'refused', said: { state: 'refused_by_site', said } });
  if (isRefused(facts)) return refused(`the site refused the request (${status})`);
  const [error] = map.errors;
  if (isStillThere && error !== undefined) return refused(`the site did not take it: ${error.text}`);
  const isDoubt =
    isStillThere ||
    error !== undefined ||
    !o.receives.includes(facts.origin) ||
    saysWentWrong(saidOn(facts, o.receives).join('\n'));
  return { is: isDoubt ? 'unknown' : 'taken' };
}
