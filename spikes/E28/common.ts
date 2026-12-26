// Spike E28: what the three scripts share. They ask a provider only what is on their list, at an address on their list,
// and what they write holds names, yes and no, days and a price: never a value from an account.

/** Ends a script with a message for the person at the screen. It never holds a key or an answer of the provider. */
export class Stop extends Error {}

export type Env = Readonly<Record<string, string | undefined>>;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function keysFrom<const N extends string>(env: Env, names: readonly N[]): Record<N, string> {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0)
    throw new Stop(`Not set: ${missing.join(', ')}. Start the script through run.sh, which asks for it.`);
  return Object.fromEntries(names.map((name) => [name, env[name]?.trim() ?? ''])) as Record<N, string>;
}

const DIGITS_IN_A_NAME = 3;
const DAYS_AT_MOST = 4_000;
const DOLLARS_A_MONTH_AT_MOST = 100;

/** The result of a run. A thing that could be an account, a balance or an id does not fit through any of its ways in. */
export class Result {
  readonly #lines: string[] = [];

  yesNo(what: string, yes: boolean): void {
    this.#add(what, yes ? 'yes' : 'no');
  }
  names(what: string, names: readonly string[]): void {
    for (const name of names)
      if (!/^[A-Za-z][A-Za-z_>-]*(?:\d+[A-Za-z_>-]*)*$/.test(name) || !plain(name))
        throw new Stop(`A name under "${what}" looks like a value. Nothing of it was written.`);
    this.#add(what, names.length === 0 ? 'none' : names.join(', '));
  }
  days(what: string, days: number): void {
    if (!Number.isInteger(days) || days < 0 || days > DAYS_AT_MOST)
      throw new Stop(`"${what}" is not a number of days.`);
    this.#add(what, `${days} days`);
  }
  price(what: string, dollars: number): void {
    const cents = Math.round(dollars * 100);
    if (!(dollars >= 0 && dollars <= DOLLARS_A_MONTH_AT_MOST) || Math.abs(cents - dollars * 100) > 1e-6)
      throw new Stop(`"${what}" is not a monthly price.`);
    this.#add(what, `$${(cents / 100).toFixed(2)} a month`);
  }
  text(): string {
    return this.#lines.join('\n');
  }
  #add(what: string, answer: string): void {
    if (!/^[A-Za-z][A-Za-z0-9 _/{}',:-]*$/.test(what) || !plain(what))
      throw new Stop('A line of the result is named by something that looks like a value.');
    this.#lines.push(`- ${what}: ${answer}`);
  }
}

/** No long run of letters, as an id has, and no more digits than a name needs. */
function plain(text: string): boolean {
  return (
    text.replace(/\D/g, '').length <= DIGITS_IN_A_NAME &&
    text.split(/[^A-Za-z0-9]+/).every((w) => w.length <= 30)
  );
}

/** Every name of a field in an answer, with `>` between a field and what is in it. The values are not looked at. */
export function fieldNames(value: unknown, before = ''): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => fieldNames(item, before)))].sort();
  if (typeof value !== 'object' || value === null) return [];
  const names = Object.entries(value).flatMap(([name, inner]) => [
    `${before}${name}`,
    ...fieldNames(inner, `${before}${name}>`),
  ]);
  return [...new Set(names)].sort();
}

export type Json = Readonly<Record<string, unknown>>;
export const object = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface Answer {
  status: number;
  ok: boolean;
  body: Json;
}
export interface Ask {
  in?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, string>>;
  body?: Json;
  headers?: Readonly<Record<string, string>>;
}
export type Call = (operation: string, ask?: Ask) => Promise<Answer>;

const ANSWER_MS = 30_000;

/**
 * The only way out. `operation` is a method and a path as the provider writes them, such as `GET /accounts/{id}/orders`.
 * An address or an operation that is not on the script's own list is refused before anything is sent, and a redirect
 * is not followed, since it would carry the key along.
 */
export function caller(o: {
  address: string;
  addresses: readonly string[];
  operations: readonly string[];
  headers: Readonly<Record<string, string>>;
  fetcher: Fetch;
}): Call {
  if (!o.addresses.includes(o.address))
    throw new Stop(`This script asks only ${o.addresses.join(' and ')}. Nothing was sent.`);
  return async (operation, ask = {}) => {
    if (!o.operations.includes(operation))
      throw new Stop(`${operation} is not on the list of this script. Nothing was sent.`);
    const [method = '', path = ''] = operation.split(' ');
    const filled = path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(ask.in?.[name] ?? ''));
    const url = new URL(filled, o.address);
    if (url.origin !== o.address) throw new Stop(`${operation} leads to another address. Nothing was sent.`);
    for (const [name, value] of Object.entries(ask.query ?? {})) url.searchParams.set(name, value);
    let response: Response;
    try {
      response = await o.fetcher(url.href, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(ANSWER_MS),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...o.headers,
          ...ask.headers,
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(ask.body ?? {}) }),
      });
    } catch {
      throw new Stop(`${operation} got no answer.`);
    }
    const body = object(await response.json().catch(() => null));
    return { status: response.status, ok: response.ok, body };
  };
}

const DAY_MS = 86_400_000;
export const dayBefore = (today: Date, days: number): string =>
  new Date(today.getTime() - days * DAY_MS).toISOString().slice(0, 10);

/** How many days before today the oldest of these dates lies. Null when there is none. */
export function reach(dates: readonly string[], today: Date): number | null {
  const times = dates.map((date) => Date.parse(date)).filter((time) => !Number.isNaN(time));
  return times.length === 0 ? null : Math.max(0, Math.floor((today.getTime() - Math.min(...times)) / DAY_MS));
}

/** Runs a script from the command line. What was found before a stop is still shown. 0: everything asked for was shown. */
export async function main(run: (result: Result) => Promise<boolean>): Promise<void> {
  const result = new Result();
  try {
    process.exitCode = (await run(result)) ? 0 : 1;
  } catch (error) {
    // The text of an unknown fault could hold what a provider sent. Only its kind is shown.
    console.error(
      error instanceof Stop ? error.message : `The script itself failed (${(error as Error).name}).`,
    );
    process.exitCode = 2;
  }
  if (result.text() !== '') console.log(result.text());
}
