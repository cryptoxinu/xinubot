/** What a site answers when it sends a browser away. Without a status the page itself says so. */
export interface RefusalSeen {
  status: number | null;
}

/** A page with more text than this has let us in. */
const SHORT = 1500;
/** The sentences of the large sites. A rule against programs is none of them: it is a text of the page and no answer. */
const SAID =
  /unusual (?:traffic|activity) from your|detected unusual traffic|too many requests|ungewöhnlichen? datenverkehr|zu viele anfragen|trafic (?:inhabituel|exceptionnel)|trop de requêtes|tráfico inusual|demasiadas solicitudes/i;

/** A technical refusal by the status or, on a short page, by one of those sentences. A check for a person is none. */
export function refusalIn(status: number, text: string): RefusalSeen | null {
  if (status === 403 || status === 429) return { status };
  return text.length < SHORT && SAID.test(text) ? { status: null } : null;
}

/** One plain sentence, and what to do now (R-547). */
export const refusalText = (host: string, { status }: RefusalSeen): string =>
  `${host} ${status === null ? 'answered that it gets too many requests' : `answered ${status}`} and showed no page, ` +
  'so this site is over for this task. Look the same thing up at another source, and say in one sentence what the site ' +
  'answered and what you used instead.';
