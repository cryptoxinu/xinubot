import { EffectNotApplied } from '../../engine/types.ts';
import { Quoted, XinuError, withMore } from '../../errors.ts';

const firstLine = (e: unknown): string =>
  (e instanceof Error ? e.message : '').split('\n')[0]?.slice(0, 200) ?? '';

/** The first line of an error of the browser names what stands in the page, as a control that is in the way. */
const byPage = (message: string, applied?: { applied: false }): XinuError =>
  new Quoted(new XinuError('tool_failed', message, applied));
export const unreadable = (e: unknown): XinuError => byPage(`the page cannot be read: ${firstLine(e)}`);
/** The page chose the address, and why it is closed can name it. */
export const blocked = (r: { url: string; why: string }): XinuError =>
  new Quoted(
    new XinuError('policy_blocked', `the page did not go to this address: ${r.why}`, {
      address: r.url.slice(0, 500),
    }),
  );

export function openFailure(why: string): XinuError {
  if (/ERR_CERT|ERR_SSL/.test(why))
    return new XinuError(
      'tool_failed',
      'the certificate of this site is broken: look the same thing up at another source',
    );
  if (/Timeout|ERR_TIMED_OUT/.test(why)) return new XinuError('timeout', 'the page did not open in time');
  if (/Download is starting|ERR_ABORTED/.test(why))
    return new XinuError(
      'invalid_argument',
      'this address is a file and no page: read or download it instead',
    );
  if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_EMPTY/.test(why))
    return new XinuError(
      'tool_failed',
      'this site did not answer: try once more, then look the same thing up at another source',
    );
  if (/closed|crashed/i.test(why)) return new XinuError('tool_failed', 'the browser ended');
  return new XinuError('tool_failed', 'the page does not open');
}

const notTaken = (why: string): string => `the page did not take it: ${why.replace(/^\w+\.\w+: /, '')}`;
export const NOT_USABLE = 'the element is hidden, covered or cannot be used now';
/** It ended before anything was given to the page, and says so. */
export function notGiven(e: unknown, isGone: boolean): Error {
  if (e instanceof EffectNotApplied) return e;
  if (e instanceof XinuError) return withMore(e, { applied: false });
  const why = firstLine(e);
  if (isGone || /Timeout/.test(why))
    return new XinuError('tool_failed', isGone ? 'the page is gone' : NOT_USABLE, { applied: false });
  return byPage(notTaken(why), { applied: false });
}
/** It was given to the page. Without an answer nobody knows what became of it. */
export function actFailure(e: unknown): XinuError {
  const why = firstLine(e);
  if (/Timeout/.test(why))
    return new XinuError(
      'timeout',
      'the page gave no answer in time, so it may have taken it: look at the page before you do it again',
    );
  return byPage(notTaken(why));
}
