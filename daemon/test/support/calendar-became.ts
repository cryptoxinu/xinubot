import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { LeaseLost } from '../../src/engine/types.ts';
import type { Called } from '../../src/tools/types.ts';
import { type CalendarTest, calendarStart, eventsOf, factsOf, textOf } from './calendar-start.ts';
import { DAY, pass, soon } from './calendar-stops.ts';
import { VIENNA, davStart } from './dav-start.ts';
import type { AtWork } from './engine-start.ts';
import { sam } from './fake-auth/profiles.ts';
import { no as noGoogle } from './fake-calendar/google.ts';
import type { Entry } from './fake-calendar/index.ts';
import { no as noGraph } from './fake-mail/graph.ts';

// One calendar service of each kind with the same handles, for what can happen to a change on its way.

export const SERVICES = ['google', 'microsoft', 'dav'] as const;
export type ServiceName = (typeof SERVICES)[number];
export const DANA = 'dana@firm.example';
/** Its place in the list does not hold any more, it is no page, one event in it is none, or it leads to itself. */
export const BROKEN = ['expired', 'malformed', 'partial', 'itself'] as const;
export type Broken = (typeof BROKEN)[number];
/** The minutes from eight in the morning on, over and over within five hours. */
const minuteOf = (n: number): string =>
  `${String(8 + Math.floor((n % 230) / 60)).padStart(2, '0')}:${String((n % 230) % 60).padStart(2, '0')}`;

/** The owner's own calendar and a second one, "Team", which only they see. One event of a name is there at the most. */
export interface Side {
  x: CalendarTest;
  account: string;
  /** An hour of the owner's own at noon, or a meeting that somebody else called. */
  put: (title: string, isInvitation?: boolean) => void;
  /** The service receives the next creation and refuses it without making the event. */
  rejectCreate: () => void;
  /** The next change never gets there until `release`. `then`: what somebody does at that moment. */
  holds: (then?: () => void) => void;
  release: () => void;
  /** The next change is made and its answer never comes. `then`: what somebody does before anybody looks. */
  loses: (then?: () => void) => void;
  move: (title: string) => void;
  remove: (title: string) => void;
  /** So thoroughly that the service says no more than that it is not there. */
  purge: (title: string) => void;
  /** The service says that it is there, and not what it is. */
  spoil: (title: string) => void;
  /** So many of the owner's own on that morning, called "Talk 0" and so on, of which a page has a few. */
  many: (count: number) => void;
  /** What is wrong with the next page after the first one, or with a calendar that comes in one piece. */
  breaks: (how: Broken) => void;
  /** The next event that is asked for by itself comes after so long. */
  slow: (ms: number) => void;
  /** Nobody can read the calendar Team for now. */
  shutTeam: () => void;
  /** Everything works again. */
  mend: () => void;
  /** So many are there now, in whichever calendar. */
  count: (title: string) => number;
  writes: () => { status: number }[];
  mails: () => string[];
}

export async function sideOf(t: TestContext, p: ServiceName): Promise<Side> {
  return p === 'dav' ? davSide(t) : suiteSide(t, p);
}

async function suiteSide(t: TestContext, p: 'google' | 'microsoft'): Promise<Side> {
  const x = await calendarStart(t);
  const { calendars } = x;
  const account = await x.link(p, sam);
  const book = x.book(sam);
  const team = book.calendar({ name: 'Team' });
  const all = (title: string): Entry[] => book.entries.filter((e) => e.title === title && !e.gone);
  const one = (title: string): Entry => all(title)[0] ?? assert.fail(`there is no ${title}`);
  return {
    ...{ x, account },
    put(title, isInvitation = false) {
      book.put({
        ...{ title, start: { at: `${DAY}T12:00`, zone: 'Europe/Vienna' } },
        ...(isInvitation ? { by: DANA, guests: [{ address: sam.email, answer: 'none' }] } : {}),
      });
    },
    rejectCreate() {
      const answer = p === 'google' ? noGoogle(400, 'badRequest') : noGraph(400, 'ErrorInvalidRequest');
      calendars.refuse(answer, { when: /\/calendars\/[^/]+\/events$/ });
    },
    holds(then = () => undefined) {
      calendars.holdsNext = true;
      calendars.before = (asked) => {
        if (asked.method === 'GET') return Promise.resolve();
        calendars.before = () => Promise.resolve();
        then();
        return Promise.resolve();
      };
    },
    release: () => calendars.release(),
    loses(then = () => undefined) {
      calendars.losesNext = true;
      calendars.after = (asked) => {
        if (asked.method === 'GET' || asked.status >= 300) return Promise.resolve();
        calendars.after = () => Promise.resolve();
        then();
        return Promise.resolve();
      };
    },
    move: (title) => book.move(one(title), team),
    remove: (title) => (one(title).gone = true),
    purge: (title) => book.purge(one(title)),
    spoil(title) {
      const cut = (e: JsonObject): JsonObject =>
        [e['summary'], e['subject']].includes(title) ? { ...e, end: null } : e;
      calendars.spoils = (_, body) => ({
        ...cut(body),
        ...Object.fromEntries(
          ['items', 'value'].flatMap((k) =>
            Array.isArray(body[k]) ? [[k, (body[k] as JsonObject[]).map(cut)]] : [],
          ),
        ),
      });
    },
    many(count) {
      book.page = 20;
      for (let n = 0; n < count; n += 1)
        book.put({ title: `Talk ${n}`, start: { at: `${DAY}T${minuteOf(n)}`, zone: 'Europe/Vienna' } });
    },
    breaks(how) {
      const next = p === 'google' ? 'nextPageToken' : '@odata.nextLink';
      const items = p === 'google' ? 'items' : 'value';
      // Those of the usual calendar alone, for all the calendars are read at the same time.
      const pages = /^(?!.*cal1).*\/(?:events|calendarView)$/;
      let [n, link]: [number, unknown] = [0, undefined];
      calendars.spoils = ({ path }, body) => {
        if (!pages.test(path)) return body;
        const before = link;
        link = body[next];
        n += 1;
        // One look has read as many pages as it reads, and the next one goes on behind them.
        if (how === 'expired' && n === (p === 'google' ? 10 : 12))
          calendars.refuse({ status: p === 'google' ? 400 : 410, body: '{}' }, { when: pages });
        if (how === 'expired' || n !== 2) return body;
        if (how === 'malformed') return { ...body, [items]: 'a page' };
        if (how === 'itself') return { ...body, [next]: before as string };
        const [one, ...others] = body[items] as JsonObject[];
        return { ...body, [items]: [{ ...one, end: null }, ...others] };
      };
    },
    slow(ms) {
      calendars.after = ({ path }) => {
        if (!/\/events\/[^/]+$/.test(path)) return Promise.resolve();
        calendars.after = () => Promise.resolve();
        return Promise.resolve(x.clock.set(ms));
      };
    },
    shutTeam: () => calendars.refuse({ status: 403, body: '{}' }, { times: 500, when: /cal1/ }),
    mend() {
      calendars.refusals.length = 0;
      calendars.spoils = null;
      calendars.after = () => Promise.resolve();
    },
    count: (title) => all(title).length,
    writes: () => calendars.writes(),
    mails: () => book.mails.map((m) => `${m.what} ${m.to}`),
  };
}

async function davSide(t: TestContext): Promise<Side> {
  const { x, dav, home, connect } = await davStart(t);
  const team = dav.calendar('Team', { sharedWith: [] });
  const account = await connect();
  const names = (c: typeof home, title: string): string[] =>
    [...c.files].filter(([, f]) => f.body.includes(`\r\nSUMMARY:${title}\r\n`)).map(([name]) => name);
  const one = (title: string): string => names(home, title)[0] ?? assert.fail(`there is no ${title}`);
  const take = (title: string): void => {
    home.files.delete(one(title));
    home.version += 1;
  };
  return {
    ...{ x, account },
    put: (title) =>
      dav.put(home, `${title.toLowerCase().replaceAll(' ', '-')}.ics`, [
        ...[`${VIENNA}${DAY.replaceAll('-', '')}T120000`, 'DURATION:PT1H', `SUMMARY:${title}`],
      ]),
    rejectCreate: () => dav.refuse('PUT', { status: 400, body: '' }),
    holds(then = () => undefined) {
      dav.holdsNext = true;
      dav.before = (asked) => {
        if (!['PUT', 'DELETE'].includes(asked.method)) return Promise.resolve();
        dav.before = () => Promise.resolve();
        then();
        return Promise.resolve();
      };
    },
    release: () => dav.release(),
    loses(then = () => undefined) {
      dav.losesNext = true;
      dav.after = (asked) => {
        if (!['PUT', 'DELETE'].includes(asked.method) || asked.status >= 300) return Promise.resolve();
        dav.after = () => Promise.resolve();
        then();
        return Promise.resolve();
      };
    },
    move(title) {
      const name = one(title);
      dav.keep(team, `moved-${name}`, home.files.get(name)?.body ?? '');
      home.files.delete(name);
      home.version += 1;
    },
    ...{ remove: take, purge: take },
    spoil(title) {
      const file = home.files.get(one(title));
      if (file !== undefined) file.odd = 'empty';
    },
    many(count) {
      for (let n = 0; n < count; n += 1)
        dav.put(home, `talk-${n}.ics`, [
          `${VIENNA}${DAY.replaceAll('-', '')}T${minuteOf(n).replace(':', '')}00`,
          ...['DURATION:PT1H', `SUMMARY:Talk ${n}`],
        ]);
    },
    breaks(how) {
      const [first] = home.files.values();
      if (how === 'expired') dav.refuse('REPORT', { status: 403, body: '' }, 1, /\/home\/$/);
      else if (first !== undefined) first.odd = how === 'malformed' ? 'hollow' : 'empty';
    },
    slow(ms) {
      dav.after = ({ body }) => {
        if (!body.includes('multiget')) return Promise.resolve();
        dav.after = () => Promise.resolve();
        return Promise.resolve(x.clock.set(ms));
      };
    },
    shutTeam: () => dav.refuse('REPORT', { status: 403, body: '' }, 500, /\/team\//),
    mend() {
      dav.refusals.length = 0;
      dav.after = () => Promise.resolve();
      for (const f of home.files.values()) delete f.odd;
    },
    count: (title) => names(home, title).length + names(team, title).length,
    writes: () => dav.writes(),
    mails: () => [],
  };
}

/** By which a model names an event that is there. */
export async function named(x: CalendarTest, w: AtWork, title: string): Promise<JsonObject> {
  const all = eventsOf(factsOf(await x.tool(w, 'list', { from: DAY, to: DAY })));
  const e = all.find((one) => one['title'] === title) ?? assert.fail(`there is no ${title}`);
  return { account: e['account'] as string, eventId: e['id'] as string, version: e['version'] as string };
}
/** The call to its end, with the owner's yes where one is needed. */
export async function done(x: CalendarTest, w: AtWork, op: string, args: JsonObject): Promise<Called> {
  const c = await soon(x, x.begin(w, op, args));
  if (c.wait?.needs !== 'approval') return c;
  x.decide(x.actionOf(c).id, 'once');
  const said = await soon(x, x.beginOn(w, c, 'decision')).catch((e: unknown) => {
    // A run is over once nobody knows what became of its work. Then the card says so, and not the call.
    if (e instanceof LeaseLost) return c;
    throw e;
  });
  if (said === c) return c;
  assert.notEqual(said.wait?.needs, 'approval', textOf(said));
  return said;
}
/**
 * Whole days go by, as over a machine that sleeps. Whatever is looked for in them begins once that half of a day is over
 * and has time for its answer: a time limit that ran out in the same leap would cut off every look.
 */
export async function days(x: CalendarTest, n: number): Promise<void> {
  for (let half = 0; half < 2 * n; half += 1) {
    await x.clock.jump(12 * 60 * 60_000 + 1000);
    await pass(x, 10_000, 60);
  }
}
/** The card of an action of which nobody knows what became. */
export function cardOf(
  x: CalendarTest,
  actionId: string,
): { id: string; state: string; text: string; actions: string[] } {
  const row = x.read((r) =>
    r
      .prepare(
        `SELECT id, state, body FROM cards WHERE action_id = ? AND json_extract(body, '$.code') = 'outcome_unknown'`,
      )
      .get([actionId]),
  );
  if (row === undefined) return assert.fail('there is no card');
  const { text, actions } = JSON.parse(String(row['body'])) as { text: string; actions: string[] };
  return { id: String(row['id']), state: String(row['state']), text, actions };
}
