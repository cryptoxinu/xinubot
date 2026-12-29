import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { CallSheet, CallVoice, Json, JsonObject, PhoneLineSheet, SignInAnswer } from '@xinu/proto';
import { finds, plays, says } from '../../kept/talk.ts';
import { app as accountsApp } from '../../support/connections-journey.ts';
import { startFixtureWeb } from '../../support/fixture-web.ts';
import { mayConnect } from '../../support/mail-daemon.ts';
import { until } from '../../support/model-lab.ts';
import { freePort } from '../../support/program.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import {
  APP,
  type FakeCall,
  type FakeTelnyx,
  OUTSIDE,
  fakeTelnyx,
  isPlayed,
} from '../support/fake-telnyx.ts';
import { type FakeVoices, fakeVoices } from '../support/fake-voices.ts';
import { BOTS_NUMBER, HOST, NUMBER, ORDER, OWNER, PATH, page, signs, wish } from '../support/office.ts';
import { SoundApp } from '../support/sound-app.ts';

const OWNERS = '+13125550167';
const KEY = 'a-made-up-key';

interface Real {
  d: WholeDaemon;
  telnyx: FakeTelnyx;
  voices: FakeVoices;
  line: PhoneLineSheet;
  row(): Record<string, unknown>;
  body(): JsonObject;
  /** From the order to the ringing at the business. */
  calls(): Promise<FakeCall>;
  lines(): Promise<string[]>;
}
/** The daemon with the adapters of the build, on services that this test plays by their documents. */
async function real(t: TestContext, voice: CallVoice = 'gemini'): Promise<Real> {
  const web = await startFixtureWeb(t);
  web.set(`${HOST}${PATH}`, page());
  const port = await freePort();
  const telnyx = fakeTelnyx(t, web, port);
  const voices = fakeVoices(web);
  let asks: JsonObject = {};
  const talk = plays({ ' ': [() => finds('call', 'propose', asks), says('It is with you now.')] });
  const d = await wholeDaemon(t, talk, { web, rules: mayConnect, calls: { port } });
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
    ...{ d, telnyx, voices, line: sheet as unknown as PhoneLineSheet },
    row: () => d.rows('SELECT * FROM calls ORDER BY rowid DESC')[0] ?? {},
    body: () => JSON.parse(String(card()['body'])) as JsonObject,
    async calls() {
      asks = wish(d.host.clock.now());
      await d.ask(await d.thread(), ORDER);
      const said = d.script.seen.at(-1)?.blocks.at(-1)?.body ?? '';
      await until(
        `the sheet, after ${said} ${d.lines.slice(-5).join('')}`,
        () => x.body()['step'] === 'sheet',
      );
      const sheet = x.body()['sheet'] as unknown as CallSheet;
      const n = telnyx.calls.length;
      await d.phone.change('POST', `/calls/${sheet.actionId}/sign`, signs(d, sheet));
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

for (const voice of ['gemini', 'openai', 'grok'] as const)
  test(`lines.whole_${voice}: a call from the order to its result, through the real adapters`, async (t) => {
    const x = await real(t, voice);
    const { telnyx, voices, d } = x;
    assert.match(String(x.line.rules), /can close the account/);
    await d.phone.change('POST', '/calls/choice', { keepText: true });
    const c = await x.calls();
    assert.equal(c.to, NUMBER);
    // The service ends it by itself, writes nothing down, and is given one order for one signature.
    assert.equal(c.order['time_limit_secs'], 300);
    assert.equal(c.order['record'], undefined);
    assert.equal(c.order['from'], BOTS_NUMBER);
    assert.equal(c.order['command_id'], x.row()['action_id']);
    // The words were ready before anybody was rung.
    assert.match(voices.read.at(-1) ?? '', /^Hi, I'd like a table for two/);

    voices.hears.push('Fennel Kitchen, hello.', 'We have a table at seven.');
    voices.answers = (asked) =>
      asked.startsWith('A telephone call is over')
        ? { say: 'They keep a table for two at seven.' }
        : {
            say: 'Seven is perfect, thank you.',
            notes: { agrees: [{ line: 1, what: 'A table for two at seven.' }], ends: true },
          };
    telnyx.isSlow = true;
    await telnyx.picksUp(c);
    telnyx.speaks(c);
    await isPlayed(() => c);
    // Its hello is written down while the bot speaks already, and interrupts nothing.
    const hello = "SELECT n FROM call_lines_now WHERE who = 'them' AND state = 'said'";
    await until('its hello is written down', () => d.rows(hello).length === 1);
    telnyx.isSlow = false;
    telnyx.heard(c);
    assert.equal(c.cleared, 0);
    telnyx.speaks(c);
    await until(`it is over, after ${d.lines.slice(-8).join('')}`, () => x.body()['step'] === 'over');
    assert.ok(c.actions.includes('hangup'));
    assert.deepEqual(await x.lines(), [
      'them: Fennel Kitchen, hello.',
      `bot: ${voices.read.find((w) => w.startsWith('Hi,')) ?? ''}`,
      'them: We have a table at seven.',
      'bot: Seven is perfect, thank you.',
    ]);
    const body = x.body();
    assert.deepEqual(body['agreed'], [
      { what: 'A table for two at seven.', signed: 'Any time from six to eight.' },
    ]);
    assert.match(JSON.stringify(body), /They keep a table for two at seven/);
    // What it has cost is counted, and it is less than what was signed.
    const cost = Number(x.row()['cost_micro']);
    assert.ok(cost > 15_000 && cost < Number(x.row()['most_micro'] ?? Infinity), String(cost));
    // The voice heard the sentences and not the silence between them.
    assert.ok(voices.heardBytes > 0 && voices.heardBytes < 200_000, String(voices.heardBytes));
    assert.equal(voices.keys.size, 1);
    assert.doesNotMatch(d.lines.join('\n'), new RegExp(`${KEY}|table at seven`));
  });

test('lines.take_app: the owner takes over in the middle of a sentence, and the text goes on', async (t) => {
  const x = await real(t);
  const { telnyx, voices } = x;
  const c = await x.calls();
  telnyx.isSlow = true;
  voices.hears.push('Hello?', 'Who is that?', 'We can do seven.', 'Good.');
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  const app = new SoundApp(t, x.d.phone, String(x.row()['action_id']));
  await app.takes();
  await until('the bot is silent', () => c.cleared === 1);
  const before = c.played;
  // Their own voice goes out at once, and is written down as theirs.
  const loud = Buffer.alloc(640 * 40);
  for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(i % 32 < 16 ? 9000 : -9000, i);
  for (let at = 0; at < loud.length; at += 640) app.speaks(loud.subarray(at, at + 640));
  for (let n = 0; n < 40; n += 1) app.speaks(Buffer.alloc(640));
  await until('they are heard', () => c.played > before);
  const theirs = "SELECT text FROM call_lines_now WHERE who = 'owner' AND state = 'said'";
  await until('it is written down', () => x.d.rows(theirs).length > 0);
  assert.equal(voices.asked.length, 0, 'nothing is thought while the owner speaks');
  await telnyx.hangsUp(c);
});

test('lines.take_phone: the owner is on the line once they press a key, and no machine of theirs is', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  const c = await x.calls();
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  const card = d.rows("SELECT id FROM cards WHERE kind = 'call' ORDER BY rowid DESC")[0];
  await d.phone.answer(String(card?.['id']), { kind: 'take' });
  await until('their telephone rings', () => telnyx.newest().to === OWNERS);
  const own = telnyx.newest();
  await telnyx.picksUp(own);
  await isPlayed(() => own);
  const owner = (): unknown => d.rows('SELECT owner FROM call_talks')[0]?.['owner'];
  assert.equal(owner(), 'called', 'whoever has only answered is not on the line');
  telnyx.presses(own, '1');
  await until('they are on the line', () => owner() === 'on');
  const [there, here] = [c.played, own.played];
  telnyx.speaks(own);
  telnyx.speaks(c);
  await until('each hears the other', () => c.played > there && own.played > here);
  await telnyx.hangsUp(own);
  await until('the bot goes on', () => owner() === null);
  await telnyx.hangsUp(c);
  await until('it is over', () => x.body()['step'] === 'over');
});

test('lines.lost_answer: the service took the order and its answer was lost, so the call is found and goes on', async (t) => {
  const x = await real(t);
  const { telnyx, voices } = x;
  telnyx.losesAnswer = true;
  const c = await x.calls();
  telnyx.losesAnswer = false;
  voices.hears.push('Fennel Kitchen, hello.');
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  await isPlayed(() => c);
  const n = telnyx.calls.length;
  await telnyx.hangsUp(c);
  await until('it is over', () => x.body()['step'] === 'over');
  assert.equal(x.body()['outcome'], 'done');
  assert.equal(telnyx.calls.length, n, 'nobody was rung twice');
});

test('lines.voicemail: a machine answers, so the name and the number are left after its tone, and it is told as that', async (t) => {
  const x = await real(t);
  const { telnyx, voices } = x;
  const c = await x.calls();
  voices.hears.push('Please leave a message after the tone.');
  await telnyx.picksUp(c);
  telnyx.speaks(c);
  const heard = "SELECT n FROM call_lines_now WHERE who = 'them' AND state = 'said'";
  await until('the machine is heard', () => x.d.rows(heard).length === 1);
  await telnyx.tells('call.machine.greeting.ended', { call_control_id: c.id, result: 'beep_detected' });
  await until(`it is over, after ${x.d.lines.slice(-5).join('')}`, () => x.body()['step'] === 'over');
  assert.equal(x.body()['outcome'], 'voicemail');
  assert.match(JSON.stringify(x.body()['said']), /A machine took a message/);
  assert.match(voices.read.at(-1) ?? '', /my number is \(312\) 555-0167\..*goodbye\.$/);
  assert.equal(voices.asked.filter((q) => !q.startsWith('A telephone call is over')).length, 0);
  assert.ok(c.actions.includes('hangup'));
});

test('lines.number_gone: a number that the service has taken back calls nobody', async (t) => {
  const x = await real(t);
  const n = x.telnyx.calls.length;
  x.telnyx.numbers = [];
  await assert.rejects(x.calls());
  assert.equal(x.telnyx.calls.length, n);
});

test('lines.forged: whatever has no signature of the service is refused, and starts nothing', async (t) => {
  const { telnyx, d } = await real(t);
  const n = telnyx.calls.length;
  const forged = await telnyx.tells(
    'call.initiated',
    { call_control_id: 'x', from: NUMBER, to: BOTS_NUMBER, direction: 'incoming' },
    { forged: true },
  );
  assert.equal(forged, 403);
  assert.equal(telnyx.calls.length, n);
  assert.deepEqual(d.rows('SELECT * FROM call_ins'), []);
});

test('lines.strange: a call that nobody here knows is ended, so that nobody listens to silence', async (t) => {
  const { telnyx } = await real(t);
  const c = await telnyx.rings('+12125550199');
  await telnyx.tells('call.answered', { call_control_id: c.id });
  await until('it is ended', () => c.actions.includes('hangup'));
});

test('lines.misread: other words than those of the sheet are never spoken, and nobody is rung with them', async (t) => {
  const x = await real(t);
  const n = x.telnyx.calls.length;
  x.voices.misreads = 1000;
  await assert.rejects(x.calls());
  assert.equal(x.telnyx.calls.length, n);
  assert.equal(x.body()['step'], 'over');
  assert.equal(x.body()['outcome'], 'failed');
});

test('lines.closed: the service closes the account, so nothing is called and the owner is told once', async (t) => {
  const x = await real(t);
  const n = x.telnyx.calls.length;
  x.telnyx.isClosed = true;
  await assert.rejects(x.calls());
  assert.equal(x.telnyx.calls.length, n);
  const told = x.d.rows(
    "SELECT id FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'phone_line_closed'",
  );
  assert.equal(told.length, 1);
});

/** The owner lets the bot answer, without appointments. */
async function answers(d: WholeDaemon): Promise<void> {
  const { sheet } = await d.phone.change('POST', '/calls/answering/offer', {
    ...{ minutes: 5, monthMicro: 100_000_000 },
  });
  const authority = d.phone.own({ kind: 'answering', sheet: sheet as Json }) as unknown as JsonObject;
  await d.phone.change('POST', '/calls/answering', { authority });
}
const CALLER = '+12125550199';

test('lines.answered: somebody calls the number of the bot, and it speaks, hears them and writes down what they want', async (t) => {
  const x = await real(t);
  const { telnyx, voices, d } = x;
  await answers(d);
  voices.hears.push('Hi, this is Vale. Please have them call me back.');
  voices.answers = (asked) =>
    asked.startsWith('A telephone call is over')
      ? { say: 'Vale wants to be called back.' }
      : { say: "I'll pass that on. Goodbye.", notes: { ends: true } };
  const c = await telnyx.rings(CALLER);
  await until('it is answered', () => c.actions.includes('answer'));
  // Nothing of it is recorded, by the service neither.
  assert.equal(c.order['record'], undefined);
  await isPlayed(() => c);
  assert.match(voices.read.at(-1) ?? '', /^Hi, Robin Lark's phone, how can I help\?/);
  telnyx.speaks(c);
  await until(`it is over, after ${d.lines.slice(-5).join('')}`, () => x.body()['step'] === 'over');
  assert.ok(c.actions.includes('hangup'), 'the line does not stay open behind it');
  assert.equal(x.body()['number'], CALLER);
  assert.doesNotMatch(d.lines.join('\n'), /Vale|5550199/);
});

test('lines.answering_closed: the service closes the account while the bot answers, so nobody is answered any more and the owner is told once', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  await answers(d);
  telnyx.isClosed = true;
  const c = await telnyx.rings(CALLER);
  const told = (): number =>
    d.rows("SELECT id FROM cards WHERE kind = 'notice' AND body ->> 'code' = 'phone_line_closed'").length;
  await until('the owner is told', () => told() === 1);
  await telnyx.rings(CALLER);
  const view = (await d.phone.call('GET', '/calls')) as { answers: boolean; line: { state: string } };
  assert.deepEqual([view.answers, view.line.state, told()], [false, 'closed', 1]);
  assert.ok(!c.actions.includes('answer'));
});

test('lines.stop: at an orderly end of the daemon nobody is left on the line', async (t) => {
  const x = await real(t);
  const { telnyx, d } = x;
  await answers(d);
  const c = await telnyx.rings(CALLER);
  await isPlayed(() => c);
  await d.stop();
  assert.ok(c.actions.includes('hangup'));
});
