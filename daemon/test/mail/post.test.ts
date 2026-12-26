import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ConnectionError } from '../../src/connections/oauth.ts';
import type { Credentials } from '../../src/connections/types.ts';
import { type Letter, writtenOut } from '../../src/connectors/mail/letter.ts';
import { SmtpPoster } from '../../src/connectors/mail/post/smtp.ts';
import type { Poster } from '../../src/connectors/mail/post/types.ts';
import { GmailPoster, GraphPoster } from '../../src/connectors/mail/post/web.ts';
import { EffectNotApplied } from '../../src/engine/types.ts';
import { systemClock } from '../../src/clock.ts';
import { Dialer } from '../../src/web/egress/dialer.ts';
import { EgressLog } from '../../src/web/egress/log.ts';
import { Http } from '../../src/web/http.ts';
import { startSmtp } from '../support/fake-mail/smtp.ts';
import { arrived } from '../support/fake-mail/arrived.ts';
import { scratch } from '../support/fake-network.ts';
import { startFixtureWeb } from '../support/fixture-web.ts';

const ICLOUD = ['sam.doe', 'icloud.com'].join('@');
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const letter = (more: Partial<Letter> = {}): Letter => ({
  ...{ from: { address: ICLOUD, name: 'Sam' }, to: ['dana@firm.example'], cc: ['kim@x.example'] },
  ...{ bcc: ['ann@y.example'], subject: 'The key', key: 'act_01JZ0000000000000000000000' },
  ...{ at: Date.UTC(2026, 11, 26), text: Buffer.from('.\n..\nIt is at the desk.'), files: [], ...more },
});
async function lab(t: TestContext) {
  const web = await startFixtureWeb(t);
  const log = new EgressLog({
    path: join(scratch(t), 'egress.jsonl'),
    clock: systemClock,
    room: () => undefined,
  });
  t.after(() => log.close());
  const dialer = new Dialer({ net: web.net, clock: systemClock, log, paused: () => false });
  const http = new Http({ dialer: () => dialer, clock: systemClock, ca: web.ca });
  const entries: Record<string, string> = { address: ICLOUD, password: PASSWORD };
  const c = (more: Record<string, string> = {}): Credentials => ({
    token: () => Promise.resolve('the-token'),
    entry: (name) => ({ ...entries, ...more })[name],
    claims: () => null,
  });
  const smtp = new SmtpPoster({ dialer: () => dialer, clock: systemClock, ca: web.ca });
  const send = (
    p: Poster,
    l = letter(),
    o: { threadId?: string; c?: Credentials; signal?: AbortSignal; mayGo?: () => void } = {},
  ) =>
    p.post(
      o.c ?? c(),
      {
        ...{ letter: l, mayGo: o.mayGo ?? (() => undefined) },
        ...(o.threadId === undefined ? {} : { threadId: o.threadId }),
      },
      o.signal ?? t.signal,
    );
  return { web, c, send, smtp, gmail: new GmailPoster(http), graph: new GraphPoster(http) };
}
/** It is proved that nothing went out. */
const notSent = (e: unknown): boolean => e instanceof EffectNotApplied;
const nobodyKnows = (e: unknown): boolean => e instanceof Error && !(e instanceof EffectNotApplied);

test('mail.post: Google gets the mail and its thread in one question, and Microsoft the mail as it is', async (t) => {
  const { web, send, gmail, graph } = await lab(t);
  const raw = writtenOut(letter(), { isMarked: true }).toString('latin1');
  web.set('gmail.googleapis.com', { type: 'application/json', body: '{"id":"m-9","threadId":"t-1"}' });
  web.set('graph.microsoft.com', { status: 202, body: '' });
  assert.deepEqual(await send(gmail, letter(), { threadId: 't-1' }), { messageId: 'm-9', threadId: 't-1' });
  assert.deepEqual(await send(graph), {});
  const [google, microsoft, ...more] = web.asked;
  assert.deepEqual(more, []);
  assert.deepEqual(
    [google?.method, google?.path, microsoft?.method, microsoft?.path],
    ['POST', '/upload/gmail/v1/users/me/messages/send?uploadType=multipart', 'POST', '/v1.0/me/sendMail'],
  );
  assert.ok(google?.body.includes(raw) === true && google.body.includes('{"threadId":"t-1"}'));
  assert.equal(Buffer.from(microsoft?.body ?? '', 'base64').toString('latin1'), raw);
});

test('mail.post: a refusal is proof that nothing went, and a fault of the service is none', async (t) => {
  const { web, send, gmail, graph } = await lab(t);
  for (const [p, host] of [
    [gmail, 'gmail.googleapis.com'],
    [graph, 'graph.microsoft.com'],
  ] as const) {
    for (const status of [400, 403, 413, 429]) {
      web.set(host, { status, body: '{}' });
      await assert.rejects(send(p), notSent, `${host} ${status}`);
    }
    web.set(host, { status: 401, body: '{}' });
    await assert.rejects(send(p), (e: Error) => notSent(e) && e.cause instanceof ConnectionError);
    for (const answer of [
      { status: 503, body: '' },
      { status: 408, body: '' },
      { status: 302, headers: { location: 'https://mail.example/done' }, body: '' },
      { status: 304, body: '' },
      { stall: 'cut', body: 'half of it' },
    ] as const) {
      const n = web.asked.length;
      web.set(host, answer);
      await assert.rejects(send(p), nobodyKnows, JSON.stringify(answer));
      assert.equal(web.asked.length, n + 1, 'it is never asked twice');
    }
  }
  // Nothing was there that could have taken it.
  web.net.names.delete('gmail.googleapis.com');
  await assert.rejects(send(gmail), notSent);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(send(graph, letter(), { signal: stopped.signal }), notSent);
});

test('mail.post: by SMTP all readers get it, the hidden ones stand in no line, and the text is what was approved', async (t) => {
  const { web, send, smtp } = await lab(t);
  const server = await startSmtp(t, web);
  server.users.set(ICLOUD, PASSWORD);
  await send(smtp);
  const [mail, ...more] = server.taken;
  assert.deepEqual(more, []);
  assert.deepEqual([mail?.from, mail?.to], [ICLOUD, ['dana@firm.example', 'kim@x.example', 'ann@y.example']]);
  assert.equal(mail?.raw.toString('latin1'), writtenOut(letter(), { leavesOutBcc: true }).toString('latin1'));
  assert.doesNotMatch(mail.raw.toString('latin1'), /ann@y\.example/);
  assert.ok(server.said.indexOf('STARTTLS') < server.said.indexOf('AUTH PLAIN'));
  assert.ok(!server.said.join('\n').includes(PASSWORD));
  // One that has hidden readers alone.
  await send(smtp, letter({ to: [], cc: [] }));
  assert.deepEqual(server.taken[1]?.to, ['ann@y.example']);
});

/** Each of these letters has the low byte of a sign that ends a line, ends a name or parts two of them. */
const SLY = 'a\u010d\u010aBcc\u013a\u0120spy@evil.example\u010d\u010a\u010d\u010aOther\u0120words';

test('mail.answer_ids: an id that a stranger made up adds no line and no reader, whoever takes the mail in', async (t) => {
  const { web, send, gmail, graph, smtp } = await lab(t);
  const server = await startSmtp(t, web);
  server.users.set(ICLOUD, PASSWORD);
  web.set('gmail.googleapis.com', { type: 'application/json', body: '{"id":"m-9"}' });
  web.set('graph.microsoft.com', { status: 202, body: '' });
  const ways: [string, Poster, () => string][] = [
    [
      'gmail',
      gmail,
      () => /message\/rfc822\r\n\r\n([^]*?)\r\n--=_up_/.exec(web.asked.at(-1)?.body ?? '')?.[1] ?? '',
    ],
    ['graph', graph, () => Buffer.from(web.asked.at(-1)?.body ?? '', 'base64').toString('latin1')],
    ['smtp', smtp, () => server.taken.at(-1)?.raw.toString('latin1') ?? ''],
  ];
  const seen = letter();
  const usual = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'MIME-Version'];
  for (const [who, poster, last] of ways) {
    for (const [answers, thread] of [
      [{ id: SLY, references: ['m1@x.example'] }, []],
      [
        { id: 'm2@x.example', references: [SLY, 'm1@x.example', 'grün@x.example'] },
        ['<m1@x.example> <m2@x.example>'],
      ],
    ] as const) {
      await send(poster, letter({ answers }));
      const mail = arrived(last());
      const own = who === 'smtp' ? usual : [...usual, 'Bcc', 'X-Action-Ref'];
      assert.deepEqual(
        mail.lines.map(([name]) => name).toSorted(),
        [
          ...own,
          'Content-Type',
          'Content-Transfer-Encoding',
          ...(thread.length === 0 ? [] : ['In-Reply-To', 'References']),
        ].toSorted(),
        who,
      );
      assert.deepEqual(
        mail.lines.filter(([name]) => name === 'References').map(([, v]) => v),
        thread,
        who,
      );
      assert.equal(mail.text, Buffer.from(seen.text).toString(), who);
      assert.doesNotMatch(mail.raw, /spy|evil/, who);
    }
  }
  assert.deepEqual(
    server.taken.map((m) => m.to),
    [0, 1].map(() => [...seen.to, ...seen.cc, ...seen.bcc]),
  );
});

test('mail.post: a server with a secret line from the first byte, and one that nobody knows', async (t) => {
  const { web, c, send, smtp } = await lab(t);
  const server = await startSmtp(t, web, { host: 'smtp.fastmail.com', port: 465 });
  const address = ['sam', 'fastmail.com'].join('@');
  server.users.set(address, PASSWORD);
  // Its certificate is of another name, so it is not the one that is meant.
  await assert.rejects(send(smtp, letter(), { c: c({ address }) }), notSent);
  assert.deepEqual(server.taken, []);
  const yahoo = await startSmtp(t, web, { host: 'smtp.mail.yahoo.com', port: 465 });
  const other = ['sam', 'yahoo.com'].join('@');
  yahoo.users.set(other, PASSWORD);
  await send(smtp, letter({ from: { address: other, name: null } }), { c: c({ address: other }) });
  assert.deepEqual([yahoo.taken[0]?.from, yahoo.said.includes('STARTTLS')], [other, false]);
  await assert.rejects(
    send(smtp, letter(), { c: c({ address: 'sam@own.example', server: 'mail.own.example' }) }),
    notSent,
  );
});

test('mail.post: SMTP that breaks before the end of the text has sent nothing, and after it nobody knows', async (t) => {
  const { web, send, smtp } = await lab(t);
  const server = await startSmtp(t, web);
  server.users.set(ICLOUD, PASSWORD);
  const before: [RegExp, string | null][] = [
    ...([
      [/^EHLO/, null],
      [/^AUTH/, '454 later'],
      [/^MAIL/, '550 not you'],
      [/^DATA/, '451 later'],
    ] as const),
    // One of three is refused: then nobody gets it.
    ...([
      [/^RCPT TO:<kim/, '550 nobody'],
      [/^RCPT TO:<ann/, null],
      [/^the mail$/, '554 spam'],
    ] as const),
  ].map(([when, say]) => [when, say]);
  for (const [when, say] of before) {
    server.instead.push({ when, say });
    await assert.rejects(send(smtp), notSent, String(when));
    assert.deepEqual(server.taken, [], String(when));
  }
  server.instead.push({ when: /^the mail$/, say: null });
  await assert.rejects(send(smtp), nobodyKnows);
  assert.equal(server.taken.length, 1, 'and it was taken, once');
  // "Later" is no "never", and an answer that fits to nothing says nothing: a number that no server has, one that is too
  // long, words alone, and two answers in one.
  const unclear = [
    '451 later',
    '354 what',
    '199 hm',
    '600 what',
    '999 what',
    '5500 what',
    'no',
    '550-no\r\n250 yes',
  ];
  for (const say of unclear) {
    server.instead.push({ when: /^the mail$/, say });
    await assert.rejects(send(smtp), nobodyKnows, say);
  }
  for (const say of ['550 never', '550-never\r\n550 at all', '554']) {
    server.instead.push({ when: /^the mail$/, say });
    await assert.rejects(send(smtp), notSent, say);
  }

  server.users.set(ICLOUD, 'another password');
  await assert.rejects(send(smtp), (e: Error) => notSent(e) && e.cause instanceof ConnectionError);
});

test('mail.last_look: whoever is asked last can keep the mail here, and is asked right before its first byte', async (t) => {
  const { web, send, gmail, graph, smtp } = await lab(t);
  const server = await startSmtp(t, web);
  server.users.set(ICLOUD, PASSWORD);
  web.set('gmail.googleapis.com', { type: 'application/json', body: '{"id":"m-9"}' });
  web.set('graph.microsoft.com', { status: 202, body: '' });
  const gone = (): number => server.taken.length + web.asked.length;
  for (const [n, poster] of [gmail, graph, smtp].entries()) {
    let asked = 0;
    const mayGo = (): void => {
      asked += 1;
      throw new Error('it is switched off');
    };
    await assert.rejects(send(poster, letter(), { mayGo }), notSent);
    assert.deepEqual([asked, gone()], [1, n], 'it went all the same');
    await send(poster, letter(), { mayGo: () => void (asked += 1) });
    assert.deepEqual([asked, gone()], [2, n + 1]);
  }
  // At a server of mail that is after its readers were named, which can take long.
  let heard: string[] = [];
  await send(smtp, letter(), { mayGo: () => void (heard = [...server.said]) });
  assert.equal(heard.at(-1), 'DATA');
});

test('mail.post: without a secret line no password goes, whoever stands in between', async (t) => {
  const { web, send, smtp } = await lab(t);
  const server = await startSmtp(t, web);
  server.users.set(ICLOUD, PASSWORD);
  server.offersTls = false;
  await assert.rejects(send(smtp), notSent);
  server.offersTls = true;
  server.slipsIn = '235 welcome\r\n250 fine\r\n';
  await assert.rejects(send(smtp), notSent);
  assert.ok(!server.said.some((s) => s.startsWith('AUTH')), server.said.join());
  assert.deepEqual(server.taken, []);
});
