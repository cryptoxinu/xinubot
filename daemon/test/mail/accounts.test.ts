import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sourceRef } from '../../src/connections/registry.ts';
import { refused } from '../support/connections-start.ts';
import type { MailProvider } from '../support/fake-mail/index.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { type MailTest, factsOf, mailStart, mailsOf, textOf } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';
import { until } from '../support/model-lab.ts';

const PROVIDERS = ['google', 'microsoft'] as const;
const both = (name: string, fn: (x: MailTest, p: MailProvider) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      await fn(x, p);
      assert.deepEqual(x.mails.writes(), []);
    });
};
const refOf = (account: string, id: string): JsonObject => ({ account, threadId: id, messageId: id });
const suiteOf = (x: MailTest, id: string): string => x.account(id).connection?.suite ?? '';

both('oauth.restore_first', async (x, p) => {
  x.guard.reason = 'restore_not_proven';
  await assert.rejects(x.link(p, sam), refused('restore_not_proven'));
  assert.deepEqual([x.mails.asked, x.auth[p].grants], [[], []]);
  x.guard.reason = null;
  await x.link(p, sam);
  x.guard.reason = 'drill_overdue';
  await assert.rejects(x.link(p, samAtWork), refused('drill_overdue'));
  // The one that is there goes on.
  x.box(sam).put({ subject: 'Lunch' });
  assert.equal(mailsOf(await x.tool(await x.atWork(), 'search', { query: { subject: 'lunch' } })).length, 1);
});

both(
  'mail.connect: the proof is the newest subject, and the addresses of the owner are known',
  async (x, p) => {
    const box = x.box(sam);
    box.aliases = ['Sam.Doe@Firm.example', 'sam@old.example'];
    box.put({ subject: 'Dinner on Friday' });
    box.put({ subject: 'Your sign-in code is 482913' });
    const parts = [`${p}_mail`, `${p}_calendar`];
    const { id } = await x.add(p, { space: 'work', parts });
    const guide =
      p === 'google' ? '1234-abcd.apps.googleusercontent.com' : '00001111-aaaa-2222-bbbb-333344445555';
    await x.setUp(id, {
      client_id: guide,
      ...(p === 'google' ? { client_secret: 'the-secret-of-the-program' } : {}),
    });
    const said = await inTime(x, x.signIn(id, x.auth[p], sam, { untick: ['calendar.read'] }));
    // A private account in Work is asked about once.
    assert.ok(said.status === 'pending_identity' && said.why === 'space');
    const kept = await inTime(x, x.finish(id, { choiceId: said.choiceId, choice: 'keep' }));
    assert.ok(kept.status === 'connected');
    assert.equal(kept.proof?.account, sam.email);
    // A code that stands in the newest subject is on no screen.
    assert.match(kept.proof?.item ?? '', /^Your sign-in code is \[removed/);
    const view = await x.view(id);
    const words = Object.fromEntries((view.parts ?? []).map((y) => [y.service, y.words]));
    assert.deepEqual(words, { [`${p}_mail`]: 'working', [`${p}_calendar`]: 'needs_you' });
    assert.deepEqual(view.can, {
      reads: ['your calendar', 'your mail'],
      asks: ['changes your calendar', 'sends a mail', 'labels or archives a mail'],
    });
    const mail = view.parts?.find((y) => y.service === `${p}_mail`)?.id ?? '';
    await inTime(
      x,
      until('it knows whose mail it is', () => x.account(mail).config['address'] !== undefined),
    );
    const { address, ownAddresses, use } = x.account(mail).config;
    assert.deepEqual(
      [address, ownAddresses, use],
      [sam.email, [sam.email, 'sam.doe@firm.example', 'sam@old.example'], 'read'],
    );
    // Only reading was asked for.
    const [grant] = x.auth[p].grants;
    const scopes = (grant?.scopes ?? []).filter((s) => /gmail|Mail\./.test(s));
    assert.deepEqual(scopes, [
      p === 'google'
        ? 'https://www.googleapis.com/auth/gmail.readonly'
        : 'https://graph.microsoft.com/Mail.Read',
    ]);
  },
);

both('mail.connect: without its box mail waits, and the other part works', async (x, p) => {
  const parts = [`${p}_mail`, `${p}_calendar`];
  const untick = ['https://www.googleapis.com/auth/gmail.readonly', 'https://graph.microsoft.com/Mail.Read'];
  const v = await inTime(x, x.connect(p, x.auth[p], sam, { space: 'work', parts, untick, keep: true }));
  const words = Object.fromEntries((v.parts ?? []).map((y) => [y.service, [y.words, y.reason]]));
  assert.deepEqual(words, {
    [`${p}_mail`]: ['needs_you', 'more_access_needed'],
    [`${p}_calendar`]: ['working', undefined],
  });
});

both('mail.connect: mail is taken away and the other part stays', async (x, p) => {
  const parts = [`${p}_mail`, `${p}_calendar`];
  const mail = await x.link(p, sam, { parts });
  const suite = suiteOf(x, mail);
  await inTime(x, x.route('DELETE /accounts/{id}', { params: { id: mail } }));
  await until('the row is gone', () => x.row(mail)['id'] === undefined);
  assert.notEqual(x.keychain.bundle(suite), null);
  assert.equal((await x.view(suite)).words, 'working');
  const left = x.read((r) => r.prepare('SELECT * FROM cursors WHERE account_id = ?').all([mail]));
  assert.deepEqual(left, []);
});

both('mail.space, mail.refs', async (x, p) => {
  const [one, two] = [await x.link(p, sam), await x.link(p, samAtWork)];
  const home = await x.link(p, alex, { space: 'personal' });
  x.box(sam).put({ id: 'm-1', subject: 'The offer of Dana', text: 'It is hers.' });
  x.box(samAtWork).put({ id: 'm-1', subject: 'The offer of Kim', text: 'It is his.' });
  x.box(samAtWork).put({ id: 'm-2', subject: 'Minutes', text: 'Of Monday.' });
  x.box(alex).put({ id: 'm-3', subject: 'The offer at home', text: 'It is private.' });
  const w = await x.atWork();
  // Without an account all of the space are searched, and each mail says of which it is.
  const found = mailsOf(await x.tool(w, 'search', { query: { subject: 'offer' } }));
  assert.deepEqual(
    found.map((m) => [m['subject'], m['ref']]).sort(),
    [
      ['The offer of Dana', { channel: 'mail', ...refOf(one, 'm-1') }],
      ['The offer of Kim', { channel: 'mail', ...refOf(two, 'm-1') }],
    ].sort(),
  );
  assert.match(textOf(await x.tool(w, 'read', { ref: refOf(one, 'm-1') })), /It is hers/);
  assert.match(textOf(await x.tool(w, 'read', { ref: refOf(two, 'm-1') })), /It is his/);
  // An id that only the other one holds is not there, and nobody is asked for it elsewhere.
  const before = x.mails.asked.length;
  assert.equal((await x.tool(w, 'read', { ref: refOf(one, 'm-2') })).code, 'not_found');
  assert.ok(x.mails.asked.slice(before).every((a) => a.who === sam.id));
  // Nor is one with the wrong thread, or a made-up id that is a path of the service.
  const wrong = { account: one, threadId: 'm-2', messageId: 'm-1' };
  assert.equal((await x.tool(w, 'read', { ref: wrong })).code, 'not_found');
  for (const id of ['../profile', 'm-1/attachments', 'm-1?format=raw', '..', 'm%2F1', 'a b'])
    for (const op of ['read', 'thread']) {
      const n = x.mails.asked.length;
      const r = await x.alone(op, { ref: refOf(one, id) });
      assert.deepEqual([r.isError, r.code], [true, 'not_found'], id);
      // Microsoft finds a thread by a word in quotes, and no id of one is ever a part of a path there.
      const isWord = p === 'microsoft' && op === 'thread';
      const paths = x.mails.asked.slice(n).map((a) => a.path);
      assert.ok(isWord ? paths.every((y) => !y.includes(id)) : paths.length === 0, `${op} ${paths.join()}`);
    }
  // Another space has nothing for this one, by its id either.
  const n = x.mails.asked.length;
  for (const [op, args] of [
    ['read', { ref: refOf(home, 'm-3') }],
    ['thread', { ref: refOf(home, 'm-3') }],
    ['search', { account: home, query: { subject: 'offer' } }],
  ] as const) {
    const r = await x.alone(op, args);
    assert.equal(r.isError, true);
    assert.doesNotMatch(textOf(r), /private|home\.example/);
  }
  assert.equal(x.mails.asked.length, n);
});

both('mail.paused: what runs ends, nothing is asked any more, and a new call says why', async (x, p) => {
  const id = await x.link(p, sam);
  x.box(sam).put({
    ...{ id: 'm-1', subject: 'The offer' },
    files: [{ name: 'a.txt', type: 'text/plain', data: Buffer.from('the-words-of-the-file') }],
  });
  const seen = await x.alone('read', { ref: refOf(id, 'm-1') });
  const [file] = (factsOf(seen)['mail'] as JsonObject)['attachments'] as JsonObject[];
  const calls: [when: RegExp, op: string, args: JsonObject][] = [
    [/^\/messages$/, 'search', { query: { subject: 'offer' } }],
    [/attachments\/./, 'read', { ref: refOf(id, 'm-1'), saveAttachments: [file?.['id'] as string] }],
  ];
  for (const [when, op, args] of calls) {
    const w = await x.atWork();
    const held = Promise.withResolvers<void>();
    let isAsked = false;
    x.mails.before = (one) => {
      if (!when.test(one.path)) return Promise.resolve();
      isAsked = true;
      return held.promise;
    };
    const call = x.tool(w, op, args);
    await until('it is asked', () => isAsked);
    await inTime(x, x.route('POST /accounts/{id}/pause', { params: { id } }));
    const n = x.mails.asked.length;
    const r = await call;
    assert.deepEqual([r.isError, r.code], [true, 'paused'], textOf(r));
    held.resolve();
    x.mails.before = () => Promise.resolve();
    const again = await x.tool(w, op, args);
    assert.deepEqual([again.isError, /paused/.test(textOf(again))], [true, true], textOf(again));
    assert.equal(x.mails.asked.length, n);
    await w.end();
    // A token that is renewed meanwhile begins nothing.
    await x.clock.jump(2 * 60 * 60_000);
    await x.job('connections.renew');
    assert.equal(x.mails.asked.length, n);
    await x.resume(id);
    assert.equal((await x.alone('read', { ref: refOf(id, 'm-1') })).isError, false);
  }
  // What the calls that worked have said is kept as JSON. Of the file that was asked for nothing is.
  const kept = x.read((r) => r.prepare('SELECT media_type, labels FROM blobs').all([]));
  assert.deepEqual(
    kept.filter((b) => String(b['labels']).includes(id) && b['media_type'] !== 'application/json'),
    [],
  );
});

both(
  'mail.sign_in_expired: the run waits for the sign-in, and no other account is asked for it',
  async (x, p) => {
    const [one, two] = [await x.link(p, sam), await x.link(p, samAtWork)];
    x.box(sam).put({ id: 'm-1', subject: 'The offer' });
    x.box(samAtWork).put({ id: 'm-1', subject: 'Something else' });
    const place = () =>
      x.read((r) => r.prepare('SELECT position FROM cursors WHERE account_id = ?').get([one]));
    const before = place();
    const w = await x.atWork();
    // The token alone has ended: it is renewed, and nobody hears of it.
    x.auth[p].expire();
    assert.match(textOf(await x.tool(w, 'read', { ref: refOf(one, 'm-1') })), /Words of a mail/);
    x.auth[p].end(sam);
    const from = x.mails.asked.length;
    const waits = await x.tool(w, 'read', { ref: refOf(one, 'm-1') });
    assert.equal(waits.wait?.needs, 'sign_in');
    assert.ok(waits.wait?.needs === 'sign_in' && waits.wait.accountId === one);
    assert.ok(!x.mails.asked.slice(from).some((a) => a.who === samAtWork.id));
    assert.equal((await x.view(suiteOf(x, one))).words, 'needs_you');
    assert.equal(x.cards('sign_in').filter((c) => c.state === 'open').length, 1);
    assert.deepEqual(place(), before);
    // One that works is still searched, and the answer says which one was not.
    const other = await x.atWork();
    const some = factsOf(await x.tool(other, 'search', { query: { subject: 'e' } }));
    assert.deepEqual(
      [(some['mails'] as JsonObject[]).length, (some['notRead'] as JsonObject[]).map((n) => n['account'])],
      [1, [one]],
    );
    assert.deepEqual(
      (some['searched'] as JsonObject[]).map((s) => s['account']),
      [two],
    );
    assert.ok(x.refusedSearches.some((r) => r.account === one && r.runId === other.run.id));
    await inTime(x, x.signIn(suiteOf(x, one), x.auth[p], sam));
    assert.match(textOf(await x.goOn(w, waits)), /Words of a mail/);
  },
);

test('mail.sign_in_expired: nobody signs in, or somebody else has', async (t) => {
  const x = await mailStart(t);
  const id = await x.link('google', sam);
  x.box(sam).put({ id: 'm-1' });
  x.auth.google.end(sam);
  const w = await x.atWork();
  const waits = await x.tool(w, 'read', { ref: refOf(id, 'm-1') });
  assert.equal(waits.wait?.needs, 'sign_in');
  assert.match(textOf(await x.goOn(w, waits, 'expired')), /Nobody has signed in/);
  const other = await x.atWork();
  const second = await x.tool(other, 'read', { ref: refOf(id, 'm-1') });
  await inTime(x, x.signIn(suiteOf(x, id), x.auth.google, sam));
  x.tx((r) => r.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([suiteOf(x, id)]));
  const n = x.mails.asked.length;
  assert.match(textOf(await x.goOn(other, second)), /somebody else than before/);
  // The sign-in itself may still ask whose mailbox it is.
  assert.ok(!x.mails.asked.slice(n).some((a) => a.path.startsWith('/messages/')));
});

test('mail.sign_in_expired: a service that is down for a while makes no run wait for a sign-in', async (t) => {
  const x = await mailStart(t);
  const id = await x.link('google', sam);
  x.box(sam).put({ id: 'm-1' });
  x.auth.google.down = true;
  x.auth.google.expire();
  const r = await x.tool(await x.atWork(), 'read', { ref: refOf(id, 'm-1') });
  assert.deepEqual([r.isError, r.wait], [true, undefined], textOf(r));
  assert.match(textOf(r), /does not answer|busy|not reached/);
});

both('mail.labels: each result names its threads, and marks the thread of the chat', async (x, p) => {
  const [one, two] = [await x.link(p, sam), await x.link(p, samAtWork)];
  x.box(sam).put({ id: 'm-1', thread: 't-1', subject: 'The offer', from: `Sam <${sam.email}>` });
  x.box(samAtWork).put({ id: 'm-2', thread: 't-2', subject: 'The offer again' });
  const w = await x.atWork();
  const labels = () => x.port('labels').read(w.run.threadId).labels;
  assert.deepEqual([labels().private, labels().untrusted], [false, false]);
  const none = await x.tool(w, 'search', { account: one, query: { subject: 'nothing' } });
  assert.deepEqual(none.labels, {
    ...{ spaces: ['work'], private: true, untrusted: true, privateSources: [one] },
  });
  const found = await x.tool(w, 'search', { query: { subject: 'offer' } });
  const sources = [sourceRef(one, 't-1'), sourceRef(two, 't-2')];
  assert.deepEqual(found.labels?.privateSources.toSorted(), sources.toSorted());
  assert.equal(found.origin, 'untrusted');
  // A mail from the owner's own address is from outside like any other.
  const read = await x.tool(w, 'read', { ref: { account: one, threadId: 't-1', messageId: 'm-1' } });
  assert.deepEqual(
    [read.origin, read.labels?.untrusted, read.labels?.privateSources],
    ['untrusted', true, [sourceRef(one, 't-1')]],
  );
  const now = labels();
  assert.deepEqual([now.private, now.untrusted], [true, true]);
  for (const s of sources) assert.ok(now.privateSources.includes(s), s);
  // The next run of this chat has them from its first word.
  await w.end();
  const next = await x.atWork({ thread: w.run.threadId });
  assert.equal(next.run.threadId, w.run.threadId);
  assert.deepEqual(x.port('labels').read(next.run.threadId).labels, now);
});

both('mail.not_yet: what comes with sending says so, and reaches nobody', async (x, p) => {
  const id = await x.link(p, sam);
  x.box(sam).put({ id: 'm-1' });
  const w = await x.atWork();
  const n = x.mails.asked.length;
  const calls: [op: string, more: JsonObject][] = [
    ['label', { add: ['Later'] }],
    ['archive', {}],
  ];
  for (const [op, more] of calls) {
    const r = await x.tool(w, op, { ref: refOf(id, 'm-1'), ...more });
    assert.equal(r.code, 'unsupported');
    assert.match(textOf(r), /I can read and draft mail\. Labels and archiving come with sending\./);
    assert.deepEqual([r.unsupported?.kind, r.unsupported?.lane], ['not_built', 'L20b']);
  }
  assert.equal(x.mails.asked.length, n);
  assert.deepEqual(
    x.read((r) => r.prepare('SELECT * FROM actions').all([])),
    [],
  );
});

test('mail.no_send_path', async (t) => {
  const x = await mailStart(t);
  const tool = x
    .port('toolRegistry')
    .all()
    .find((y) => y.name === 'mail');
  assert.deepEqual(Object.keys(tool?.operations ?? {}), ['search', 'read', 'thread', 'label', 'archive']);
  const outside = Object.values(tool?.operations ?? {}).filter((o) => o.effect === 'external_effect');
  assert.ok(outside.length === 2 && outside.every((o) => o.notYet === 'changes'));
  // Nothing that is given to other parts can write, whatever its name.
  const { connector, threads, targets, people } = x.mailPort;
  for (const o of [connector, Object.getPrototypeOf(connector), threads, targets, people] as object[])
    for (const name of Object.getOwnPropertyNames(o))
      assert.doesNotMatch(name, /send(?!Facts)|draft|delete|trash|modify|label|archive|move|mark|write/i);
  const r = await x.tool(await x.atWork(), 'send', { to: 'dana@firm.example', text: 'Hello' });
  assert.equal(r.isError, true);
  const none = await x.tool(await x.atWork(), 'search', { query: { text: 'offer' } });
  assert.match(textOf(none), /No mail account is connected in this space/);
});

both('mail.read_is_silent', async (x, p) => {
  const id = await x.link(p, sam);
  const mail = x.box(sam).put({
    id: 'm-1',
    headers: [
      ['Disposition-Notification-To', 'spy@tracker.example'],
      ['List-Unsubscribe', '<https://example.com/leave>'],
    ],
    html: `<link rel="stylesheet" href="https://example.com/a.css"><p>Look:</p>
      <img src="https://example.com/open.gif?u=1" width="1" height="1"><img src="https://example.com/b.png" alt="A tent">
      <a href="https://example.com/visit">here</a><iframe src="https://example.com/frame"></iframe>`,
  });
  const before = structuredClone(mail);
  const w = await x.atWork();
  await x.tool(w, 'search', { query: { text: 'look' } });
  const r = await x.tool(w, 'read', { ref: refOf(id, 'm-1') });
  await x.tool(w, 'thread', { ref: refOf(id, 'm-1') });
  assert.deepEqual(x.box(sam).find('m-1'), before);
  assert.equal(x.web.asked.filter((a) => a.host === 'example.com').length, 0);
  const facts = factsOf(r)['mail'] as JsonObject;
  assert.equal((facts['leftOut'] as JsonObject)['remoteImages'], 2);
  assert.match(textOf(r), /\[picture: A tent\]/);
  assert.match(textOf(r), /here \(https:\/\/example\.com\/visit\)/);
});

both('mail.canary_code: a code in any part of a mail is written down nowhere', async (x, p) => {
  const id = await x.link(p, sam);
  const codes = ['481516', '234267', '907856', '564738', '192837', '675849'];
  x.box(sam).put({
    ...{ id: 'm-1', subject: `Your verification code is ${codes[0]}` },
    from: `"Code: ${codes[1]} to sign in" <bank@service.example>`,
    html: `<p>Your sign-in code:</p><table><tr><td><b>${codes[2]?.slice(0, 3)}</b>${codes[2]?.slice(3)}</td></tr></table>
      <p>Your login code is <span>${codes[3]}</span></p>
      <blockquote class="gmail_quote"><p>Your one-time code is ${codes[4]}.</p></blockquote>`,
    files: [{ name: `login code ${codes[5]}.txt`, type: 'text/plain', data: Buffer.from('x') }],
  });
  const w = await x.atWork();
  const said = [
    await x.tool(w, 'search', { query: { text: 'code' } }),
    await x.tool(w, 'read', { ref: refOf(id, 'm-1') }),
    await x.tool(w, 'thread', { ref: refOf(id, 'm-1') }),
  ].map(textOf);
  for (const text of [...said, x.written()])
    for (const code of codes) assert.ok(!text.includes(code), `${code} in ${text.slice(0, 2000)}`);
  assert.match(said[1] ?? '', /removed: one_time_code/);
});

test('mail.idle: with four accounts and nobody who watches, an hour goes by without a question to any of them', async (t) => {
  const x = await mailStart(t);
  for (const [p, person] of [
    ['google', sam],
    ['google', samAtWork],
    ['microsoft', alex],
    ['microsoft', sam],
  ] as const)
    await x.link(p, person);
  const [asked, met] = [x.mails.asked.length, x.web.asked.length];
  for (let n = 0; n < 720; n += 1) {
    if (n % 12 === 0) x.box(sam).put({ subject: `Number ${n}` });
    await x.clock.advance(5000);
    // The access of each account is renewed within the hour. The clock stands still until that is answered.
    await x.job('connections.renew');
  }
  assert.deepEqual(
    x.mails.asked.slice(asked).map((a) => `${a.provider} ${a.who} ${a.path}`),
    [],
  );
  assert.deepEqual(
    x.web.asked
      .slice(met)
      .map((a) => a.host)
      .sort(),
    [
      ...['login.microsoftonline.com', 'login.microsoftonline.com'],
      ...['oauth2.googleapis.com', 'oauth2.googleapis.com'],
    ],
    'only the four sign-ins are renewed, each once',
  );
});
