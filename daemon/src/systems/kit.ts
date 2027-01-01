/** What lies beside the code of every step, at `kit/ask.mjs`. */
export const KIT = 'kit/ask.mjs';
/** What a step wants to ask, for the daemon to ask in its place. */
export const ASKS = 'out/asks.json';
/** Where the answers stand that it has so far, by `keyOf`. */
export const ANSWERS = 'in/answers.json';

/** One question as a step writes it down. */
export interface Asking {
  use: string;
  /** With its query, as the site reads it. */
  path: string;
  body?: string;
  type?: string;
}
/** The kit reckons out the same, so the two are changed together. */
export const keyOf = ({ use, path, body, type }: Asking): string =>
  JSON.stringify([use, path, body ?? null, type ?? null]);

/**
 * A step has no network. It says all that it wants to know, ends, and is started again from its beginning with the
 * answers: so its result stays a function of what it was given, and each run can be done twice (entry 1947).
 */
export const KIT_TEXT = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** [{ use, path, query?, body?, type? }] in, and an answer for each out, in the same order. */
export function asks(list) {
  if (!existsSync('${ANSWERS}'))
    throw new Error('asks() works in a step of a system with "uses". A test gives your own functions a recorded answer');
  const known = JSON.parse(readFileSync('${ANSWERS}', 'utf8'));
  const wanted = list.map(({ use, path, query = {}, body, type }) => {
    const search = new URLSearchParams(query).toString();
    const text = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
    return {
      use: String(use),
      path: search === '' ? String(path) : path + (String(path).includes('?') ? '&' : '?') + search,
      ...(text === undefined ? {} : { body: text, type: type ?? 'application/json' }),
    };
  });
  const keyOf = (a) => JSON.stringify([a.use, a.path, a.body ?? null, a.type ?? null]);
  const missing = new Map(wanted.filter((a) => !Object.hasOwn(known, keyOf(a))).map((a) => [keyOf(a), a]));
  if (missing.size > 0) {
    writeFileSync('${ASKS}', JSON.stringify([...missing.values()]));
    process.exit(0);
  }
  return wanted.map((a) => {
    const { status, type, file } = known[keyOf(a)];
    return {
      ...{ status, ok: status >= 200 && status < 300, type, file },
      bytes: () => readFileSync(file),
      text: () => readFileSync(file, 'utf8'),
      json: () => JSON.parse(readFileSync(file, 'utf8')),
    };
  });
}
/** The same for a single question. Several that do not wait for each other go faster in one asks(). */
export const ask = (one) => asks([one])[0];
`;
