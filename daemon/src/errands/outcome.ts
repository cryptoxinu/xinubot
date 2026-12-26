import type { FormFacts } from '../browser/types.ts';
import type { PageMap } from './types.ts';
import { referenceIn, saysFailed, saysReceived } from './words.ts';

export type Said =
  | { state: 'accepted'; said: string; reference?: string }
  | { state: 'refused_by_site'; said: string }
  | { state: 'unconfirmed'; said: string };

const unsure = (said: string): Said => ({ state: 'unconfirmed', said });

/**
 * What came of the last press, from what the site said and nothing else (rule 21). `sent`: the fields of the page that was
 * sent. Whatever is not plain is `unconfirmed`, for "sent" is said only when the site has said so.
 */
export function outcomeOf(
  after: { facts: FormFacts; map: PageMap } | null,
  o: { sent: readonly string[]; receives: readonly string[] },
): Said {
  if (after === null) return unsure('the page could not be read after the press');
  const { facts, map } = after;
  const status = facts.lastRequest?.status;
  const isStillThere = map.fields.some((f) => o.sent.includes(f.id));
  if (isStillThere && map.errors.length > 0)
    return { state: 'refused_by_site', said: `the site did not take it: ${map.errors[0]?.text ?? ''}` };
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429)
    return { state: 'refused_by_site', said: `the site refused the request (${status})` };
  if (status === undefined) return unsure('no answer of the site to the request was seen');
  // A server that failed may have kept it all the same.
  if (status >= 400) return unsure(`the site answered with an error (${status})`);
  if (!o.receives.includes(facts.origin)) return unsure('the site led to another address');
  if (facts.signIn === 'form') return unsure('the site asks to sign in');
  if (map.wants !== undefined) return unsure('the site asks for something else first');
  if (map.puzzle !== 'none') return unsure('the site shows a check that only you can pass');
  if (isStillThere) return unsure('the form is still there, and nothing says that it was taken');
  if (map.errors.length > 0) return unsure('the page after it shows an error');
  // A number of a case beside words of failure is that of the failure.
  if (saysFailed(facts.text)) return unsure('the page after it says that something is missing or went wrong');
  const reference = referenceIn(facts.text);
  if (!saysReceived(facts.text) && reference === null)
    return unsure('the page after it does not say that the form arrived');
  return {
    ...{ state: 'accepted', said: 'the site says that it has received the form' },
    ...(reference === null ? {} : { reference }),
  };
}
