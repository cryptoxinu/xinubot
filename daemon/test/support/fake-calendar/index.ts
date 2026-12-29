import type { JsonObject } from '@xinu/proto';
import type { Clock } from '../../../src/ports.ts';
import type { FakeAuth, Person } from '../fake-auth/server.ts';
import { json } from '../fake-mail/box.ts';
import { no as noGraph } from '../fake-mail/graph.ts';
import type { Answer, Asked, FixtureWeb } from '../fixture-web.ts';
import { Book } from './book.ts';
import { type Question, answerGoogle } from './google.ts';
import { answerGraph } from './graph.ts';
import { answerContacts, answerPeople } from './people.ts';

export { Book, type Card, type Entry, type When } from './book.ts';

export type CalendarProvider = 'google' | 'microsoft';
const PLACES = {
  google: { host: 'www.googleapis.com', below: '/calendar/v3' },
  microsoft: { host: 'graph.microsoft.com', below: '/v1.0/me' },
} as const;
const PEOPLE = 'people.googleapis.com';

/** One question that came, and what was said to it. */
export interface CalendarAsked {
  provider: CalendarProvider;
  method: string;
  path: string;
  query: URLSearchParams;
  body: JsonObject;
  who: string | null;
  status: number;
}

/**
 * The calendars of made-up people at Google and Microsoft, on the internet of a test. It takes the tokens of the stand-in
 * for sign-ins and keeps the scopes of both services, and writes down everything that it is asked.
 */
export class FakeCalendars {
  readonly asked: CalendarAsked[] = [];
  /** Said in the place of an answer, each once, to the questions whose path it names. Nothing is done then. */
  readonly refusals: { answer: Answer; when?: RegExp }[] = [];
  /** The next change is made, and its answer is lost on the way. */
  losesNext = false;
  /** The next change is made, and what is said of it is of no use to anybody. */
  garblesNext = false;
  /** The next change is taken with a 202, which says nothing of what came of it. It is done, or left until `release`. */
  acceptsNext: 'done' | 'later' | null = null;
  /** What becomes of an answer on the way, as of a service that has gone wrong. */
  spoils: ((one: CalendarAsked, body: JsonObject) => JsonObject) | null = null;
  /** The next change is taken and its line is cut before anything of it is done. `release` does it, however late. */
  holdsNext = false;
  release: () => void = () => undefined;
  /** Waited for before each answer, and after what was asked for has been done. */
  before: (one: CalendarAsked) => Promise<void> = () => Promise.resolve();
  after: (one: CalendarAsked) => Promise<void> = () => Promise.resolve();
  /** The clock on the wall of whoever gets a calendar here. */
  zone = 'Europe/Vienna';
  readonly #books = new Map<string, Book>();
  readonly #clock: Pick<Clock, 'now'>;
  readonly #auth: Record<CalendarProvider, FakeAuth>;

  constructor(web: FixtureWeb, clock: Pick<Clock, 'now'>, auth: Record<CalendarProvider, FakeAuth>) {
    [this.#clock, this.#auth] = [clock, auth];
    for (const p of ['google', 'microsoft'] as const)
      web.set(`${PLACES[p].host}/*`, (_, r) => this.#answer(p, r));
    web.set(`${PEOPLE}/*`, (_, r) => this.#answer('google', r));
  }

  /** The calendars of this person, one empty one at first. */
  book(p: Person): Book {
    const there = this.#books.get(p.id);
    if (there !== undefined) return there;
    const book = new Book(p, this.zone, () => this.#clock.now());
    this.#books.set(p.id, book);
    return book;
  }
  refuse(answer: Answer, o: { times?: number; when?: RegExp } = {}): void {
    for (let n = 0; n < (o.times ?? 1); n += 1)
      this.refusals.push({ answer, ...(o.when === undefined ? {} : { when: o.when }) });
  }
  /** Everything that could have changed something there, whether it did or not. */
  writes(): CalendarAsked[] {
    return this.asked.filter((a) => a.method !== 'GET' && !/freeBusy$|getSchedule$/.test(a.path));
  }

  async #answer(provider: CalendarProvider, r: Asked): Promise<Answer> {
    const url = new URL(r.path, 'https://calendar.example');
    const token = (r.headers.authorization ?? '').replace(/^Bearer /, '');
    const grant = this.#auth[provider].grants.find((g) => g.access.has(token));
    const works = grant?.alive === true && (grant.access.get(token) ?? 0) > this.#clock.now();
    const isBook = r.host === PEOPLE;
    const below = isBook ? '/v1' : PLACES[provider].below;
    const one: CalendarAsked = {
      ...{ provider, method: r.method, query: url.searchParams, status: 0 },
      path: url.pathname.startsWith(below) ? url.pathname.slice(below.length) : `elsewhere ${url.pathname}`,
      body: r.body === '' ? {} : (JSON.parse(r.body) as JsonObject),
      who: works ? grant.person.id : null,
    };
    this.asked.push(one);
    await this.before(one);
    const isGoogle = provider === 'google';
    const said = (): Answer => {
      const at = this.refusals.findIndex((x) => x.when?.test(one.path) ?? true);
      if (at >= 0) return this.refusals.splice(at, 1)[0]?.answer ?? {};
      if (!works)
        return isGoogle
          ? json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, 401)
          : noGraph(401, 'InvalidAuthenticationToken');
      const ifMatch = r.headers['if-match'];
      const q: Question = {
        ...{ method: one.method, path: one.path, query: one.query, body: one.body },
        ...{ ifMatch, scopes: grant.scopes },
      };
      const book = this.book(grant.person);
      if (isGoogle) return isBook ? answerPeople(book, q) : answerGoogle(book, q);
      return answerContacts(book, q) ?? answerGraph(book, q, String(r.headers['prefer'] ?? ''));
    };
    if (this.holdsNext && one.method !== 'GET') {
      this.holdsNext = false;
      this.release = () => void said();
      return { status: 200, body: ' '.repeat(100), stall: 'cut' };
    }
    const accepts = one.method === 'GET' ? null : this.acceptsNext;
    if (accepts !== null) {
      this.acceptsNext = null;
      this.release = () => void said();
      if (accepts === 'done') this.release();
    }
    let answer = accepts === null ? said() : { status: 202, body: '' };
    one.status = answer.status ?? 200;
    if (this.spoils !== null && one.status < 300)
      answer = json(this.spoils(one, JSON.parse(String(answer.body ?? '{}')) as JsonObject), one.status);
    await this.after(one);
    if (this.garblesNext && one.method !== 'GET' && one.status < 300) {
      this.garblesNext = false;
      return json({ kind: 'calendar#somethingElse' }, one.status);
    }
    if (this.losesNext && one.method !== 'GET' && one.status < 300) {
      this.losesNext = false;
      return { ...answer, body: `${String(answer.body ?? '')}${' '.repeat(100)}`, status: 200, stall: 'cut' };
    }
    return answer;
  }
}
