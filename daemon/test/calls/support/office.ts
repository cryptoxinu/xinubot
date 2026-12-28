import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { CallAnswer, CallCard, CallSheet, Json, JsonObject, PhoneLineSheet } from '@xinu/proto';
import type { Wish } from '../../../src/calls/types.ts';
import { finds, plays, says } from '../../kept/talk.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { sameInternet } from '../../support/mail-daemon.ts';
import { until } from '../../support/model-lab.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import { BACKGROUND, type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { type FakeLine, SERVICE, VOICE, startLine } from './fake-line.ts';

export const BUSINESS = 'Fennel Kitchen';
export const NUMBER = '+12125550142';
export const [HOST, PATH] = ['www.example.com', '/contact'];
export const PAGE = `https://${HOST}${PATH}`;
export const HOURS = 'Open every day from morning to midnight';
/** Who the call is for, and where they are reached. */
export const OWNER = { name: 'Robin Lark', number: '(312) 555-0167' };
/** What the owner says to have one made. */
export const ORDER = `Call ${BUSINESS} and ask for a table for two. Their page is ${PAGE}`;

/** The bot takes this for two calls to the same number. */
export const ASKS_TWICE = 'and then once more';
/** What the owner says to hear what came of it. */
export const ASKS_AFTER = 'What did they say?';

/** In millionths of a dollar. */
export const RATES = { minute: 20_000, lookUp: 5_000, second: 1_000 };
export const MINUTES = 5;
/** The look-up, the line with the telephone of the owner as a second one, and the voice at its dearest. */
export const mostOf = (r = RATES): number => r.lookUp + 2 * MINUTES * r.minute + MINUTES * 60 * r.second;

const hourIn = (zone: string, at: number): number =>
  Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).hour;
/** Where it is neither just after midnight nor soon midnight, so that no test runs into the end of a day. */
export const zoneNow = (at: number): string =>
  ['America/New_York', 'Pacific/Honolulu'].find((z) => hourIn(z, at) >= 1 && hourIn(z, at) < 20) ??
  assert.fail('it is midnight everywhere');

export const wish = (at: number, change: Partial<Wish> = {}): JsonObject => ({
  ...({
    ...{ business: BUSINESS, number: '(212) 555-0142', page: PAGE, about: 'table' },
    asks: 'A table for two tonight at seven.',
    ...{ tells: ['It is for two people.'], mayAgree: ['Any time from six to eight.'], minutes: MINUTES },
    hours: {
      ...{ zone: zoneNow(at), said: HOURS },
      open: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '24:00' }],
    },
    ...change,
  } as unknown as JsonObject),
});
/** The page of the business. `more` is what else stands there. */
export const page = ({
  title = `${BUSINESS} – Contact`,
  number = '(212) 555-0142',
  hours = HOURS,
  more = 'We cook what the market has today, and we are glad to see you.',
} = {}): { body: string } => ({
  body: `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>
<p>Call us at ${number} to have a table kept for you.</p><p>${hours}.</p><p>${more}</p></main></body></html>`,
});

export interface Shown {
  id: string;
  state: string;
  body: CallCard;
}
/** What is there of calls in any daemon that has a line. */
export type Phoned = Omit<Office, 'd' | 'web' | 'line' | 'orders' | 'hears' | 'sheet'>;
export interface Office {
  d: WholeDaemon;
  web: FixtureWeb;
  line: FakeLine;
  /** Every card of a call, the oldest first. */
  cards(): Shown[];
  /** The newest one. */
  card(): Shown;
  shows(step: CallCard['step'], id?: string): Promise<Shown>;
  answer(card: Shown, a: CallAnswer): Promise<JsonObject>;
  /** The owner says where they are reached, and types the code that came there. */
  reached(o?: typeof OWNER): Promise<Shown>;
  /** Asks for the call in a new thread, and gives what the bot was told of it. */
  orders(o?: {
    said?: string;
    asks?: Partial<Wish>;
    thread?: string;
    /** Another way to say it than from an app that proves nothing. */
    by?: (thread: string, said: string) => Promise<JsonObject>;
  }): Promise<string>;
  /** Asks in this chat what came of the call, and gives what the bot was told. */
  hears(threadId: string): Promise<string>;
  /** The same up to a sheet that can be signed. */
  sheet(): Promise<Shown & { sheet: CallSheet }>;
  sign(sheet: CallSheet, key?: string): Promise<JsonObject>;
  prices(r?: Partial<typeof RATES>): Promise<void>;
  /** The call as its row has it. */
  row(id: string): Record<string, unknown>;
}

/** What came of the tool that the model used last. */
const toldIn = (seen: Seen | undefined): string =>
  seen?.blocks.findLast((b) => b.type === 'tool_result')?.body ?? '';

export const signs = (d: WholeDaemon, sheet: CallSheet): JsonObject => ({
  authority: d.phone.own({ kind: 'call', sheet: sheet as unknown as Json }) as unknown as JsonObject,
});

/** What the owner does with the cards of calls in this daemon, on this line. */
export function phoned({ d, line }: Pick<Office, 'd' | 'line'>): Phoned {
  const x: Phoned = {
    cards: () =>
      d.rows("SELECT id, state, body FROM cards WHERE kind = 'call' ORDER BY rowid").map((c) => ({
        ...{ id: String(c['id']), state: String(c['state']) },
        body: JSON.parse(String(c['body'])) as CallCard,
      })),
    card: () => x.cards().at(-1) ?? assert.fail('there is no card'),
    async shows(step, id) {
      const now = (): Shown | undefined =>
        id === undefined ? x.cards().at(-1) : x.cards().find((c) => c.id === id);
      await until(
        `the step ${step}, after ${now()?.body.step ?? 'no card'}`,
        () => now()?.body.step === step,
      );
      return now() ?? assert.fail();
    },
    answer: (card, a) => d.phone.answer(card.id, a as unknown as Json),
    async reached({ name, number } = OWNER) {
      const card = await x.shows('number');
      const n = line.codes.length;
      await x.answer(card, { kind: 'number', name, number });
      await until('the code', () => line.codes.length > n);
      const { code } = line.codes.at(-1) ?? assert.fail();
      await x.answer(card, { kind: 'code', code });
      return x.shows('sheet', card.id);
    },
    sign: (sheet) => d.phone.change('POST', `/calls/${sheet.actionId}/sign`, signs(d, sheet)),
    async prices(r = {}) {
      const { minute, lookUp, second } = { ...RATES, ...r };
      const put = (provider: string, model: string, units: JsonObject) =>
        d.phone.change('POST', '/prices', { entry: { kind: 'price', provider, model, units } });
      await put(SERVICE.provider, SERVICE.model, { call_minute: minute, number_lookup: lookUp });
      await put(VOICE.provider, VOICE.model, { second });
    },
    row: (id) => d.rows('SELECT * FROM calls WHERE action_id = ?', id)[0] ?? assert.fail(`no call ${id}`),
  };
  return x;
}

/** The number of the bot, and what all its calls of one month may cost. */
export const BOTS_NUMBER = '+16465550120';
export const MONTH = 500_000_000;
/** The owner signs the sheet of the phone service. */
export async function signLine(d: WholeDaemon, monthMicro = MONTH): Promise<PhoneLineSheet> {
  const wish = { accountId: SERVICE.accountId, number: BOTS_NUMBER, monthMicro };
  const { sheet } = await d.phone.change('POST', '/calls/line/offer', wish);
  const authority = d.phone.own({ kind: 'phone_line', sheet: sheet as Json }) as unknown as JsonObject;
  await d.phone.change('POST', '/calls/line', { authority });
  return sheet as unknown as PhoneLineSheet;
}

/** The whole daemon with a phone line that is not real, the page of a business, and prices for everything. */
export async function office(
  t: TestContext,
  o: {
    hasPrices?: false;
    isSigned?: false;
    more?: Parameters<typeof wholeDaemon>[2];
    /** What the model says that reads the orders of the owner. Without it there is none. */
    reads?: (seen: Seen) => Turn;
  } = {},
): Promise<Office> {
  const web = await startFixtureWeb(t);
  web.set(`${HOST}${PATH}`, page());
  const line = await startLine(t);
  let asks: JsonObject = {};
  const talk = plays({
    // Of two that know the same words the first one is played.
    [ASKS_AFTER]: [finds('call', 'status', {}), says('So it went.')],
    [ASKS_TWICE]: [
      () => finds('call', 'propose', asks),
      () => finds('call', 'propose', { ...asks, asks: 'A table for three tonight at seven.' }),
      says('It is with you now.'),
    ],
    ' ': [() => finds('call', 'propose', asks), says('It is with you now.')],
  });
  const { reads } = o;
  const model = (seen: Seen): Turn =>
    seen.model === BACKGROUND ? (reads?.(seen) ?? says('{}')) : talk(seen);
  const chat = (): Seen | undefined => d.script.seen.findLast((s) => s.model !== BACKGROUND);
  const d = await wholeDaemon(t, model, {
    ...{ web, phone: line.phone },
    ...(reads === undefined ? {} : { background: true }),
    ...o.more,
  });
  assert.equal(await d.host.need('calls'), 'ready');
  const x: Office = {
    ...{ d, web, line, ...phoned({ d, line }) },
    async orders({ said = ORDER, asks: change = {}, thread, by } = {}) {
      asks = wish(d.host.clock.now(), change);
      const at = thread ?? (await d.thread());
      const state =
        by === undefined ? await d.ask(at, said) : await d.settled((await by(at, said))['runId'] as string);
      assert.equal(state, 'succeeded', d.lines.slice(-5).join('\n'));
      return toldIn(chat());
    },
    async hears(threadId) {
      assert.equal(await d.ask(threadId, ASKS_AFTER), 'succeeded', d.lines.slice(-5).join('\n'));
      return toldIn(chat());
    },
    async sheet() {
      await x.orders();
      const first = x.card();
      const card = first.body.step === 'number' ? await x.reached() : await x.shows('sheet');
      return { ...card, sheet: card.body.sheet ?? assert.fail('there is no sheet') };
    },
  };
  if (o.hasPrices !== false) await x.prices();
  if (o.isSigned !== false) await signLine(d);
  return x;
}

/** For a daemon that is a process of its own: the same web and the same line. */
export function sameWorld({ d, web, line }: Office): NodeJS.ProcessEnv {
  const folder = join(dirname(d.root), 'authority');
  mkdirSync(folder, { recursive: true });
  const passed = String(d.host.clock.now() - Date.now());
  return { ...sameInternet(web, folder), XINU_TEST_LINE: line.url, XINU_TEST_PASSED: passed };
}
/** No number was dialled more often than this in all. */
export const dialled = (x: Pick<Office, 'line'>, times: number): void =>
  assert.equal(x.line.dials.length, times, `it was dialled ${String(x.line.dials.length)} times`);

/** As `until`, for what has to be asked of the daemon. */
export async function soon(what: string, done: () => Promise<boolean>): Promise<void> {
  const limit = performance.now() + 15_000;
  while (!(await done())) if (performance.now() > limit) assert.fail(`waited in vain for ${what}`);
}
