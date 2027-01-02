import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { AnsweringSheet, CallCard, Json, JsonObject } from '@xinu/proto';
import { callsModule } from '../../../src/calls/module.ts';
import { systemClock } from '../../../src/clock.ts';
import { finds, plays, says } from '../../kept/talk.ts';
import { FakeCalendars } from '../../support/fake-calendar/index.ts';
import { sam } from '../../support/fake-auth/profiles.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { connectPart, knowsWhose, mayConnect, signIn, signInsOf } from '../../support/mail-daemon.ts';
import { until } from '../../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { type FakeLine, startLine } from './fake-line.ts';
import { OWNER, type Phoned, phoned, signLine } from './office.ts';

export const ZONE = 'America/New_York';
export const CALLER = '+12125550199';
export const LOOKS = 'Look up Vale';
/** So many days from now on the clock of the owner. */
export const day = (n: number): string =>
  Temporal.Now.zonedDateTimeISO(ZONE).toPlainDate().add({ days: n }).toString();
/** The same day as people say it. */
export const weekday = (n: number): string =>
  Temporal.PlainDate.from(day(n)).toLocaleString('en-US', { weekday: 'long' });

export interface Desk extends Phoned {
  d: WholeDaemon;
  line: FakeLine;
  web: FixtureWeb;
  calendars: FakeCalendars;
  /** What a stop of the daemon would keep for the calls now, in milliseconds. */
  stopsFor(): number;
  accountId: string;
  /** Signs the sheet for answering, with appointments or without. */
  answers(o?: {
    appointments?: false;
    mayMove?: false;
    from?: string;
    to?: string;
    monthMicro?: number;
  }): Promise<AnsweringSheet>;
  /** What the one who talks was told of the free times, once they are there: each as it is said. */
  free(): Promise<string[]>;
  /** Somebody calls, and the bot has said its first words. */
  rings(number?: string | null): Promise<string>;
  /** The card of the newest call. */
  now(): CallCard;
  over(): Promise<CallCard>;
}
/** The whole daemon with a line, a calendar and the number of the owner, before anybody may be answered. */
export async function desk(t: TestContext): Promise<Desk> {
  const web = await startFixtureWeb(t);
  const auth = signInsOf(web);
  const calendars = new FakeCalendars(web, systemClock, auth);
  calendars.zone = ZONE;
  const line = await startLine(t);
  line.way = 'stays';
  const calls = callsModule({ phone: line.phone, answering: true });
  const talk = plays({ [LOOKS]: [finds('contacts', 'search', { query: 'vale' }), says('Found.')] });
  const d = await wholeDaemon(t, talk, {
    web,
    phone: line.phone,
    rules: mayConnect,
    swap: (m) => (m.name === 'calls' ? calls : m),
  });
  for (const name of ['calls', 'connections', 'calendar-contacts'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  d.store.tx((tx) => tx.prepare('UPDATE devices SET time_zone = ?').run([ZONE]));
  await d.thread();
  const x = phoned({ d, line });
  await x.prices();
  await signLine(d);
  await d.phone.change('POST', '/calls/number', { ...OWNER });
  await until('the code', () => line.codes.length === 1);
  await d.phone.change('POST', '/calls/number', { code: line.codes[0]?.code ?? '' });
  const own = await connectPart(d, auth.google, 'google_calendar', sam, 'personal', ['google_contacts']);
  const accountId = own.part;
  await knowsWhose(d, accountId);
  await signIn(d, auth.google, sam, accountId, { use: 'read_write' });
  const book = d.rows("SELECT id FROM accounts WHERE kind = 'contacts'")[0]?.['id'];
  await knowsWhose(d, String(book));
  const now = (): CallCard => x.card().body;
  return {
    ...{ ...x, d, line, web, calendars, accountId, now },
    stopsFor: () => calls.stopsFor?.() ?? 0,
    async answers({ appointments, mayMove, from = '09:00', to = '17:00', monthMicro = 100_000_000 } = {}) {
      const times = {
        ...{ accountId, zone: ZONE, minutes: 30, mayMove: mayMove !== false },
        open: [{ days: [0, 1, 2, 3, 4, 5, 6], from, to }],
      };
      const { sheet } = await d.phone.change('POST', '/calls/answering/offer', {
        ...{ minutes: 5, monthMicro },
        ...(appointments === false ? {} : { appointments: times }),
      });
      const authority = d.phone.own({ kind: 'answering', sheet: sheet as Json }) as unknown as JsonObject;
      await d.phone.change('POST', '/calls/answering', { authority });
      return sheet as unknown as AnsweringSheet;
    },
    async rings(number = CALLER) {
      const n = line.takes.length;
      const id = line.rings(number);
      await until('it is answered', () => line.takes.length === n + 1);
      await until('the first words', () => line.now().said.length > 0);
      return id;
    },
    async free() {
      const brief = (): string => line.thoughts.at(-1)?.brief ?? '';
      await until('the free times are there', () => {
        line.they('Hello?');
        return /\n {2}1\. /.test(brief());
      }).catch(() => assert.fail(brief()));
      const [, list = ''] = /Free times[^\n]*\n([^]*?)\nTo make one/.exec(brief()) ?? [];
      return list.split('\n').map((l) => l.replace(/^ *\d+\. /, ''));
    },
    async over() {
      await until(`the end, after ${now().step}`, () => now().step === 'over');
      return now();
    },
  };
}
/** The short notes after answered calls. */
export const notes = (d: WholeDaemon): string[] =>
  d
    .rows(
      "SELECT body ->> 'text' AS text FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'call_answered'",
    )
    .map((r) => String(r['text']));
