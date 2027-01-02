/** How a page and what it sends name one case of a support desk: a ticket, a thread, a conversation. */

/** A name and its value, as an attribute, an address or a request has them. */
export type Named = readonly [name: string, value: string];

/** One case, and not the visit of somebody to the site, the window that shows the case, or one message in it. */
const CASE =
  /^(?:.*-)?(?:(?:case|ticket|thread|conversation)s?(?:-?(?:id|key|no|nr|number|uuid|ref|token))?|chats?-?(?:session-?)?(?:id|key|no|nr|number|uuid|ref|token)|chats?-?session)$/;
const NO_CASE = /(?:^|-)(?:widget|site|account|app|embed|test|theme|message|msg)(?:-|$)/;
/** The name of an element, as `chat-20417`. */
const CASE_ID = /^(.*(?:case|ticket|thread|conversation|chat))s?[-_:]+(.+)$/i;

const plainName = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/[_:.]+/g, '-')
    .toLowerCase();
/** A word such as "open" or "1" names no case. */
const isId = (value: string): boolean => /\d/.test(value) && value.replace(/[^a-z\d]/gi, '').length >= 4;

export const isCaseName = (name: string): boolean => {
  const plain = plainName(name);
  return CASE.test(plain) && !NO_CASE.test(plain);
};
export const isCase = ([name, value]: Named): boolean => isCaseName(name) && isId(value);

/** The names and values behind the question mark of an address, and the same behind its `#`: `?case=20417`. */
export function fieldsIn(address: string): Named[] {
  const url = URL.parse(address);
  if (url === null) return [];
  const [path = '', ...more] = url.hash.slice(1).split('?');
  return [...url.searchParams, ...new URLSearchParams(more.length > 0 ? more.join('?') : path)];
}
/** Each step of its path by the one before it, and the same behind its `#`: `/tickets/20417`. */
export function stepsIn(address: string): Named[] {
  const url = URL.parse(address);
  if (url === null) return [];
  const steps = `${url.pathname}/${url.hash.slice(1).replace(/[?].*$/s, '')}`
    .split('/')
    .filter((x) => x !== '');
  return steps.map((x, i): Named => [`${steps[i - 1] ?? ''}-id`, x]);
}
export const namedIn = (address: string): Named[] => [...fieldsIn(address), ...stepsIn(address)];
/** The name that an element has for itself. */
export function namedById(id: string): Named[] {
  if (NO_CASE.test(plainName(id))) return [];
  const [, of = '', value = ''] = CASE_ID.exec(id) ?? [];
  return [[`${of}-id`, value]];
}
