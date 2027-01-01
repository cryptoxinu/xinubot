import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { CallSheet, CallVoice, Json, JsonObject, PhoneLineSheet, SignInAnswer } from '@xinu/proto';
import { telnyx as carrierOf } from '../../../src/calls/lines/telnyx.ts';
import { callsModule } from '../../../src/calls/module.ts';
import { FakeClock } from '../../support/fake-clock.ts';
import { finds, plays, says } from '../../kept/talk.ts';
import { app as accountsApp } from '../../support/connections-journey.ts';
import { startFixtureWeb } from '../../support/fixture-web.ts';
import { mayConnect } from '../../support/mail-daemon.ts';
import { until } from '../../support/model-lab.ts';
import { freePort } from '../../support/program.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { APP, type FakeCall, type FakeTelnyx, OUTSIDE, fakeTelnyx } from './fake-telnyx.ts';
import { type FakeVoices, fakeVoices } from './fake-voices.ts';
import { BOTS_NUMBER, HOST, ORDER, OWNER, PATH, page, signs, wish } from './office.ts';

export const OWNERS = '+13125550167';
export const KEY = 'a-made-up-key';

export interface Real {
  d: WholeDaemon;
  carrierClock: FakeClock;
  telnyx: FakeTelnyx;
  voices: FakeVoices;
  line: PhoneLineSheet;
  row(): Record<string, unknown>;
  body(): JsonObject;
  /** From the order to the sheet. */
  sheet(): Promise<CallSheet>;
  sign(sheet: CallSheet): Promise<unknown>;
  /** From the order to the ringing at the business. */
  calls(): Promise<FakeCall>;
  lines(): Promise<string[]>;
}
/** The daemon with the adapters of the build, on services that this test plays by their documents. */
export async function real(t: TestContext, voice: CallVoice = 'gemini', timed = false): Promise<Real> {
  const web = await startFixtureWeb(t);
  web.set(`${HOST}${PATH}`, page());
  const port = await freePort();
  const telnyx = fakeTelnyx(t, web, port);
  const voices = fakeVoices(web);
  let asks: JsonObject = {};
  const talk = plays({ ' ': [() => finds('call', 'propose', asks), says('It is with you now.')] });
  // The test service can enforce a deadline at pickup without the daemon's clock or a hangup request.
  const carrierClock = new FakeClock();
  const d = await wholeDaemon(t, talk, {
    web,
    rules: mayConnect,
    calls: { port },
    swap: (m) =>
      m.name !== 'calls'
        ? m
        : callsModule({
            isOpen: true,
            answering: true,
            port,
            ca: web.ca,
            carrier: (http) => {
              const carrier = carrierOf(http);
              if (!timed) return carrier;
              return {
                ...carrier,
                answer(l, id, o) {
                  const c = telnyx.calls.find((item) => item.id === id);
                  if (c !== undefined)
                    carrierClock.setTimer(o.mostSeconds * 1000, () => {
                      c.isOver = true;
                      c.ws?.close();
                    });
                  return carrier.answer(l, id, o);
                },
              };
            },
          }),
  });
  for (const name of ['calls', 'connections'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  const accounts = accountsApp(d.phone);
  const connects = async (service: string, entries: Record<string, string>): Promise<string> => {
    const { id } = await accounts.add(service, 'personal');
    for (const [name, value] of Object.entries(entries)) await accounts.enter(id, name, value);
    const done = (await accounts.check(id)) as unknown as SignInAnswer;
    assert.equal(done.status, 'connected', JSON.stringify(done));
    return id;
  };
  const accountId = await connects('telnyx', {
    ...{ token: KEY, app: APP, publicKey: telnyx.publicKey, outside: OUTSIDE },
  });
  await connects(`call_voice_${voice}`, { token: KEY });
  if (voice !== 'gemini') await d.phone.change('POST', '/calls/choice', { voice });
  const asked = { accountId, number: BOTS_NUMBER, monthMicro: 100_000_000 };
  const { sheet } = await d.phone.change('POST', '/calls/line/offer', asked);
  const authority = d.phone.own({ kind: 'phone_line', sheet: sheet as Json }) as unknown as JsonObject;
  await d.phone.change('POST', '/calls/line', { authority });

  // The code is read out at the number of the owner, and nobody else hears it.
  await d.thread();
  await d.phone.change('POST', '/calls/number', { ...OWNER });
  await until('their telephone rings', () => telnyx.calls.length === 1);
  const own = telnyx.newest();
  assert.equal(own.to, OWNERS);
  await telnyx.picksUp(own);
  telnyx.speaks(own);
  await until('it hangs up by itself', () => own.isOver);
  const [, digits = ''] = /is: ([\d, ]+)\./.exec(voices.read.at(-1) ?? '') ?? [];
  await d.phone.change('POST', '/calls/number', { code: digits.replaceAll(', ', '') });

  const card = () => d.rows("SELECT id, body FROM cards WHERE kind = 'call' ORDER BY rowid DESC")[0] ?? {};
  const x: Real = {
    ...{ d, carrierClock, telnyx, voices, line: sheet as unknown as PhoneLineSheet },
    row: () => d.rows('SELECT * FROM calls ORDER BY rowid DESC')[0] ?? {},
    body: () => JSON.parse(String(card()['body'])) as JsonObject,
    async sheet() {
      asks = wish(d.host.clock.now());
      await d.ask(await d.thread(), ORDER);
      const said = d.script.seen.at(-1)?.blocks.at(-1)?.body ?? '';
      await until(
        `the sheet, after ${said} ${d.lines.slice(-5).join('')}`,
        () => x.body()['step'] === 'sheet',
      );
      return x.body()['sheet'] as unknown as CallSheet;
    },
    sign: (sheet) => d.phone.change('POST', `/calls/${sheet.actionId}/sign`, signs(d, sheet)),
    async calls() {
      const sheet = await x.sheet();
      const n = telnyx.calls.length;
      await x.sign(sheet);
      await until(`the business is rung, after ${d.lines.slice(-3).join('')}`, () => telnyx.calls.length > n);
      return telnyx.newest();
    },
    async lines() {
      const id = String(x.row()['action_id']);
      const { lines } = (await d.phone.call('GET', `/calls/${id}/text`)) as unknown as {
        lines: { n: number; at: number; who: string; text: string }[];
      };
      lines.sort((a, b) => a.at - b.at || a.n - b.n);
      return lines.map((l) => `${l.who}: ${l.text}`);
    },
  };
  return x;
}

/** The owner lets the bot answer, without appointments. */
export async function answers(d: WholeDaemon): Promise<void> {
  const { sheet } = await d.phone.change('POST', '/calls/answering/offer', {
    ...{ minutes: 5, monthMicro: 100_000_000 },
  });
  const authority = d.phone.own({ kind: 'answering', sheet: sheet as Json }) as unknown as JsonObject;
  await d.phone.change('POST', '/calls/answering', { authority });
}
export const CALLER = '+12125550199';
