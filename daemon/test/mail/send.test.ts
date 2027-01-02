import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MailTarget } from '@xinu/proto';
import { signInOf } from '../../src/connections/rows.ts';
import { type Action, EffectNotApplied } from '../../src/engine/types.ts';
import { errorFields } from '../../src/errors.ts';
import { holdBytes } from '../../src/outbound/senders.ts';
import { mailKey } from '../../src/policy/mail-items.ts';
import { openOf } from '../../src/store/index.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { arrived, asSent, lineIn } from '../support/fake-mail/arrived.ts';
import { MailBox } from '../support/fake-mail/box.ts';
import { type FakeImap, startImap } from '../support/fake-mail/imap.ts';
import { HOSTS, type MailProvider, proofLines } from '../support/fake-mail/index.ts';
import { type FakeSmtp, startSmtp } from '../support/fake-mail/smtp.ts';
import { type MailTest, caughtUp, mailStart, mailsOf } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';
import { putItem } from '../support/signer.ts';
import { until } from '../support/model-lab.ts';

const DANA = 'dana@firm.example';
const KEY = 'act_01JZ0000000000000000000000';
/** With a space at the end, a dot alone and other letters: what a service or a program likes to change. */
const TEXT = 'Hello Dana,\n.\nit is at the desk — bis später. \n\nSam';
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const notSent = (e: unknown): boolean => e instanceof EffectNotApplied;
const nobodyKnows = (e: unknown): boolean => e instanceof Error && !(e instanceof EffectNotApplied);

const both = (name: string, fn: (x: MailTest, p: MailProvider, id: string) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      x.box(sam).name = 'Sam Döe';
      await fn(x, p, await x.link(p, sam));
    });
};
/** One tap of the owner, at the provider's own page, and their switch. */
async function allow(x: MailTest, p: MailProvider, id: string, untick: string[] = []): Promise<void> {
  const { url } = await x.open(id, { use: 'read_write' });
  await inTime(x, x.finish(id, x.auth[p].consent(url, { as: sam, untick })));
  x.may(id, 'sends');
}
const target = (account: string, more: Partial<MailTarget> = {}): MailTarget => ({
  ...{ channel: 'mail', account, to: [DANA], cc: [], bcc: [], subject: 'The key', attachments: [], ...more },
});
function actionOf(x: MailTest, t: MailTarget, key = KEY): Action {
  const { space, binding, config } = x.account(t.account);
  // From whom it goes, as the card said it to the owner.
  const { address, name } = config as { address: string; name?: string };
  const whole = { from: { address, ...(name === undefined || name === '' ? {} : { name }) }, ...t };
  const a = {
    ...{ id: key, account: t.account, space, binding },
    ...{ target: whole as unknown as JsonObject, idempotencyKey: key, createdAt: x.clock.now() },
  };
  return a as unknown as Action;
}
function send(x: MailTest, a: Action, text = TEXT, signal = new AbortController().signal) {
  holdBytes(a, bytes(text));
  return inTime(x, x.mailPort.sender.send(a, a.idempotencyKey ?? '', null, signal));
}
/** The same person signs in once more at the page of their provider, and the address is read under it. */
async function again(x: MailTest, p: MailProvider, id: string): Promise<void> {
  const { url } = await x.open(id, { use: 'read_write' });
  await x.finish(id, x.auth[p].consent(url, { as: sam }));
}
/** Until nobody asks beside a test any more whose mailbox it is. */
const isRead = (x: MailTest, id: string): Promise<void> =>
  inTime(
    x,
    until('its address is read', () => {
      const a = x.account(id);
      return a.config['readUnder'] === x.read((r) => signInOf(r, a));
    }),
  );
/** Where each says whose mailbox it is. */
const PROFILE = { google: /^\/profile$/, microsoft: /^$/ } as const;
const readBack = (x: MailTest, a: Action) => inTime(x, x.mailPort.sender.readBack(a));

both(
  'mail.send: a reply is what was approved, byte for byte, in its thread, with its file',
  async (x, p, id) => {
    await allow(x, p, id);
    const box = x.box(sam);
    const line: [string, string] = ['References', '<first@mail.example>'];
    box.put({ id: 'm-1', thread: 't-1', subject: 'The key', headers: [line] });
    const data = Buffer.from('a contract');
    const about = {
      ...{ mediaType: 'application/pdf', origin: 'owner' as const, maxBytes: 100 },
      labels: { spaces: ['work'], private: true, untrusted: false, privateSources: [] },
    };
    const { sha256, size } = await x.port('blobs').put(
      // eslint-disable-next-line @typescript-eslint/require-await -- one piece, and nothing to wait for
      (async function* () {
        yield data;
      })(),
      about,
    );
    const replyTo = { threadId: 't-1', messageId: 'm-1' };
    const file = { name: 'Vertrag für Dana.pdf', sha256, size };
    const t = target(id, { subject: 'Re: The key', bcc: ['ann@y.example'], replyTo, attachments: [file] });
    const a = actionOf(x, t);
    const receipt = await send(x, a);
    const [mail, ...more] = x.mails.taken;
    assert.deepEqual([more, mail?.text], [[], TEXT]);
    assert.deepEqual(
      ['From', 'To', 'Bcc', 'Subject', 'In-Reply-To', 'References', 'X-Action-Ref'].map((n) =>
        lineIn(mail?.lines ?? [], n),
      ),
      [
        ...[`=?utf-8?B?${Buffer.from('Sam Döe').toString('base64')}?= <${sam.email}>`, DANA],
        ...['ann@y.example', 'Re: The key', '<m-1@mail.example>'],
        ...['<first@mail.example> <m-1@mail.example>', KEY],
      ],
    );
    assert.deepEqual(mail?.files, [
      { name: 'Vertrag für Dana.pdf', type: 'application/pdf', data: Buffer.from(data) },
    ]);
    assert.equal(box.find('sent-1')?.thread, 't-1');
    const ref = { providerMessageId: 'sent-1', providerThreadId: 't-1' };
    assert.deepEqual([receipt.level, receipt.ref], ['submitted', p === 'google' ? ref : {}]);
    // Google has written an id of its own over ours, and it is found all the same.
    assert.deepEqual((await readBack(x, a))?.ref, ref);
    // A person of the test reads the thread on, as before.
    assert.equal(mailsOf(await x.alone('search', { query: { subject: 'The key' } })).length, 2);
  },
);

both(
  'mail.read_back: only the mark counts, and a mail that says the same is no evidence',
  async (x, p, id) => {
    await allow(x, p, id);
    const box = x.box(sam);
    const a = actionOf(x, target(id));
    // The owner has sent the very same words by hand, just now.
    box.sent({ to: [DANA], subject: 'The key', text: TEXT, at: x.clock.now() });
    // Somebody else knows the mark, and what comes in is nothing that was sent.
    box.put({ subject: 'The key', at: x.clock.now(), headers: [['X-Action-Ref', KEY]] });
    assert.equal(await readBack(x, a), null);

    // It was taken, and the service broke before it said so.
    x.mails.thenSays.push({ status: 503, body: '' });
    await assert.rejects(send(x, a), nobodyKnows);
    assert.equal(x.mails.taken.length, 1, 'it is not sent again');
    const found = await readBack(x, a);
    assert.deepEqual([found?.level, found?.ref['providerMessageId']], ['read_back', 'sent-1']);
    // Another send of the same words is another one.
    assert.equal(await readBack(x, actionOf(x, target(id), 'act_01JZ0000000000000000000001')), null);
  },
);

both('mail.send: what was not taken is not said to be sent', async (x, p, id) => {
  await allow(x, p, id);
  const a = actionOf(x, target(id));
  x.mails.refuse({ status: 503, body: '' }, { when: /^\/send$/ });
  await assert.rejects(send(x, a), nobodyKnows);
  assert.equal(await readBack(x, a), null);
  x.mails.refuse({ status: 400, body: '{}' }, { when: /^\/send$/ });
  await assert.rejects(send(x, a), notSent);
  // A file that is gone, a mail that is gone, an account of somebody else, and a stop before it.
  const gone = { name: 'a.pdf', sha256: 'a'.repeat(64), size: 1 };
  const replyTo = { threadId: 't-9', messageId: 'm-9' };
  for (const t of [target(id, { attachments: [gone] }), target(id, { replyTo })])
    await assert.rejects(send(x, actionOf(x, t)), notSent);
  await assert.rejects(send(x, { ...a, binding: a.binding + 1 }), notSent);
  await assert.rejects(send(x, a, TEXT, AbortSignal.abort()), notSent);
  assert.deepEqual(x.mails.taken, []);
  assert.equal(x.mails.asked.filter((q) => q.path === '/send').length, 2, 'each was asked once');
});

both('mail.send: whoever signs in while the mail is made ready gets nothing of it', async (x, p, id) => {
  await allow(x, p, id);
  x.box(sam).put({ id: 'm-1', thread: 't-1' });
  const a = actionOf(x, target(id, { replyTo: { threadId: 't-1', messageId: 'm-1' } }));
  const suite = x.account(id).connection?.suite ?? '';
  let n = 0;
  // The mail that is answered is read once more, and in that moment it is somebody else's mailbox.
  x.mails.before = () => {
    n += 1;
    x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([suite]));
    return Promise.resolve();
  };
  await assert.rejects(send(x, a), notSent);
  assert.deepEqual([n > 0, x.mails.writes(), x.mails.taken], [true, [], []]);
});

both('mail.send: after another sign-in nothing goes from the address of the one before', async (x, p, id) => {
  // Its address is read anew beside this sign-in, and that has to be over before another one is written there.
  const forget = "UPDATE accounts SET config = json_remove(config, '$.address') WHERE id = ?";
  x.tx((tx) => tx.prepare(forget).run([id]));
  await allow(x, p, id);
  await caughtUp(x, id);
  const old = { address: 'old@acorn.example', name: 'Old' };
  const { binding } = x.account(id);
  const before = x.read((r) => signInOf(r, x.account(id)));
  const { sender } = x.mailPort;
  // Nobody wrote down under which sign-in it was read, or it was the one before this.
  for (const [n, readUnder] of [null, before].entries()) {
    const config = JSON.stringify({ ...old, ownAddresses: [], readUnder });
    x.tx((tx) =>
      tx
        .prepare('UPDATE accounts SET binding = ?, config = json_patch(config, ?) WHERE id = ?')
        .run([binding + n, config, id]),
    );
    const key = `act_01JZ000000000000000000000${n}`;
    await assert.rejects(send(x, actionOf(x, target(id, { from: old }), key)), notSent);
    assert.equal(x.mails.taken.length, n);
    // What was switched on was for the address of before, and the sending has found out that it is another one.
    assert.equal(await sender.canSend(target(id)), 'switched_off');
    assert.equal(x.account(id).config['address'], sam.email);
    x.may(id, 'sends');
    const live = (await inTime(x, sender.liveTarget(target(id)))) as MailTarget;
    assert.deepEqual(live.from, { address: sam.email, name: 'Sam Döe' });
    await send(x, actionOf(x, live, key));
    assert.match(lineIn(x.mails.taken[n]?.lines ?? [], 'From') ?? '', new RegExp(`<${sam.email}>$`));
  }
  // One that was made before a mail said from whom it goes.
  const bare = { ...actionOf(x, target(id)), target: target(id) as unknown as JsonObject };
  await assert.rejects(send(x, bare), notSent);
  assert.equal(x.mails.taken.length, 2);
});

both(
  'mail.one_sign_in: what one sign-in was asked is not used for the next one, though it is the same person',
  async (x, p, id) => {
    await allow(x, p, id);
    x.box(sam).put({ id: 'm-1', thread: 't-1' });
    const t = target(id, { replyTo: { threadId: 't-1', messageId: 'm-1' } });
    await isRead(x, id);
    const { binding } = x.account(id);
    // While the service says whose mailbox it is, and while the answered mail is read once more.
    for (const [n, when] of [PROFILE[p], /^\/messages\/m-1/].entries()) {
      let isOver = false;
      x.mails.before = async (one) => {
        if (isOver || !when.test(one.path)) return;
        isOver = true;
        await again(x, p, id);
      };
      await assert.rejects(send(x, actionOf(x, t, `act_01JZ000000000000000000003${n}`)), notSent);
      assert.deepEqual([isOver, x.account(id).binding, x.mails.taken], [true, binding, []], String(when));
      x.mails.before = () => Promise.resolve();
      await isRead(x, id);
    }
    await send(x, actionOf(x, t));
    assert.equal(x.mails.taken.length, 1, 'and under one sign-in it goes');
  },
);

both('mail.one_sign_in: signed in again while the line is laid, nothing leaves', async (x, p, id) => {
  await allow(x, p, id);
  await isRead(x, id);
  const { names } = x.web.net;
  const found = names.get(HOSTS[p]);
  const places = Array.isArray(found) ? found : assert.fail('nobody is there');
  const suite = x.account(id).connection?.suite ?? '';
  const move = (by: number): void =>
    x.tx((tx) => {
      const n = "json_extract(config, '$.connection.inForce')";
      tx.prepare(
        `UPDATE accounts SET config = json_set(config, '$.connection.inForce', ${n} + ?) WHERE id = ?`,
      ).run([by, suite]);
    });
  let isNext = false;
  let isMoved = false;
  x.mails.before = () => Promise.resolve(void (isNext = true));
  names.set(HOSTS[p], () => {
    if (isNext && !isMoved) {
      isMoved = true;
      move(1);
    }
    return places;
  });
  await assert.rejects(send(x, actionOf(x, target(id))), notSent);
  assert.deepEqual([isMoved, x.mails.writes(), x.mails.taken], [true, [], []]);
});

both(
  'mail.read_back: sent on to where the result stands, nobody knows until it is looked for',
  async (x, p, id) => {
    await allow(x, p, id);
    const a = actionOf(x, target(id));
    // The whole mail has gone out, and the service has taken it.
    x.mails.thenSays.push({ status: 303, headers: { location: 'https://mail.example/done' }, body: '' });
    await assert.rejects(send(x, a), nobodyKnows);
    assert.equal((await readBack(x, a))?.ref['providerMessageId'], 'sent-1');
    assert.equal(x.mails.taken.length, 1, 'it went once');
  },
);

both(
  'mail.readers: an address goes as it is shown, and one that cannot go is said before the yes',
  async (x, p, id) => {
    await allow(x, p, id);
    const { sender } = x.mailPort;
    const t = target(id, { to: ['Dana@B\u00fccher.example'], cc: ['dana@xn--bcher-kva.example', DANA] });
    const live = (await inTime(x, sender.liveTarget(t))) as MailTarget;
    assert.deepEqual([live.to, live.cc], [['dana@xn--bcher-kva.example'], t.cc]);
    assert.equal(await sender.canSend(t, bytes(TEXT)), 'ok');
    await send(x, actionOf(x, live));
    assert.equal(lineIn(x.mails.taken[0]?.lines ?? [], 'To'), 'dana@xn--bcher-kva.example');
    for (const to of ['d\u00e4na@firm.example', 'dana@firm.example/other.example', 'dana'])
      await assert.rejects(async () => sender.canSend(target(id, { bcc: [to] }), bytes(TEXT)), {
        ...{ code: 'invalid_argument', details: { address: to } },
      });
  },
);

/** A file of the owner, as a draft holds it. */
async function fileOf(x: MailTest, name: string, mediaType: string) {
  const about = {
    ...{ mediaType, origin: 'owner' as const, maxBytes: 2000 },
    labels: { spaces: ['work'], private: true, untrusted: false, privateSources: [] },
  };
  const { sha256, size } = await x.port('blobs').put(
    // eslint-disable-next-line @typescript-eslint/require-await -- one piece, and nothing to wait for
    (async function* () {
      yield Buffer.from(name);
    })(),
    about,
  );
  return { name, sha256, size };
}

both(
  'mail.send: a file goes as what its approved name says, whatever else is noted of it',
  async (x, p, id) => {
    await allow(x, p, id);
    const files = [await fileOf(x, 'a.txt', 'text/html'), await fileOf(x, 'notes', 'application/x-sh')];
    await send(x, actionOf(x, target(id, { attachments: files })));
    assert.deepEqual(
      x.mails.taken[0]?.files.map((f) => [f.name, f.type]),
      [
        ['a.txt', 'text/plain'],
        ['notes', 'application/octet-stream'],
      ],
    );
  },
);

/** As long as the contract lets them be, in letters of one sign and of many. */
const LONG: [subject: string, name: string][] = [
  ['The plan of the house '.repeat(68).trim(), `${'plan '.repeat(50)}.pdf`],
  ['契約書'.repeat(300), `${'契約書'.repeat(83)}.pdf`],
  ['👩‍🚀'.repeat(300), `${'👩‍🚀'.repeat(50)}.pdf`],
];
/** What the owner sees of it, which is what was given, and what they approve. */
async function shown(x: MailTest, id: string, [subject, name]: (typeof LONG)[number]): Promise<MailTarget> {
  const account = { id, kind: 'mail', label: '' };
  const to = [{ kind: 'to' as const, handle: DANA }];
  const files = [await fileOf(x, name, 'application/pdf')];
  const t = (await inTime(x, x.mailPort.targets.build(account, to, subject, undefined, files))) as MailTarget;
  assert.deepEqual([t.subject, t.attachments[0]?.name], [subject, name]);
  return t;
}
const areShort = (raw: string): boolean => raw.split('\r\n').every((line) => line.length <= 998);

both(
  'mail.as_shown: a long subject and a long name of a file arrive as they were approved',
  async (x, p, id) => {
    await allow(x, p, id);
    for (const [n, each] of LONG.entries()) {
      const t = await shown(x, id, each);
      await send(x, actionOf(x, t, `act_01JZ000000000000000000000${n}`));
      const mail = x.mails.taken[n];
      assert.deepEqual([x.box(sam).find(`sent-${n + 1}`)?.subject, mail?.files[0]?.name], each);
      assert.ok(areShort(mail?.raw ?? ''));
    }
  },
);

both('mail.too_large: what the service will not take is said before the owner says yes', async (x, p, id) => {
  await allow(x, p, id);
  const { sender } = x.mailPort;
  const MB = 1024 * 1024;
  /** `said`: what the target says of the size, which is for nobody to believe. */
  const of = async (sizes: number[], said: number | null = null) => {
    const attachments: MailTarget['attachments'] = [];
    for (const [n, size] of sizes.entries()) {
      const { sha256 } = await fileOf(x, `${size}-${n}.pdf`, 'application/pdf');
      x.tx((tx) => openOf(tx).db.prepare('UPDATE blobs SET size = ? WHERE sha256 = ?').run([size, sha256]));
      attachments.push({ name: 'a.pdf', sha256, ...(said === null ? {} : { size: said }) });
    }
    return sender.canSend(target(id, { attachments }), bytes(TEXT));
  };
  // Microsoft takes four megabytes of a mail that is coded twice, and Google 35 of one that is coded once.
  const [fits, not] = p === 'microsoft' ? [2.15 * MB, 2.25 * MB] : [25.5 * MB, 26 * MB];
  assert.deepEqual(
    [await of([]), await of([Math.floor(fits)]), await of([Math.floor(not)])],
    ['ok', 'ok', 'too_large'],
  );
  assert.equal(
    await of([Math.floor(not / 2), Math.ceil(not / 2)]),
    'too_large',
    'two that are too large together',
  );
  assert.deepEqual([await of([Math.floor(not)], 1), await of([3], 90 * MB)], ['too_large', 'ok']);
  const gone = { name: 'the diagnosis.pdf', sha256: 'a'.repeat(64), size: 1 };
  await assert.rejects(
    async () => sender.canSend(target(id, { attachments: [gone] }), bytes(TEXT)),
    (e: Error) => {
      // The owner reads which one it is, and the log keeps no name of a file that they have deleted.
      assert.match(e.message, /“the diagnosis\.pdf” is not here any more/);
      assert.deepEqual(errorFields(e), { error: 'not_found' });
      return true;
    },
  );
  assert.deepEqual([x.mails.writes(), x.mails.taken], [[], []]);
});

both('mail.send: a file that is not the one that was approved stays here', async (x, p, id) => {
  await allow(x, p, id);
  const about = {
    ...{ mediaType: 'text/plain', origin: 'owner' as const, maxBytes: 100 },
    labels: { spaces: ['work'], private: true, untrusted: false, privateSources: [] },
  };
  const { sha256, size } = await x.port('blobs').put(
    // eslint-disable-next-line @typescript-eslint/require-await -- one piece, and nothing to wait for
    (async function* () {
      yield Buffer.from('ten a month');
    })(),
    about,
  );
  const a = actionOf(x, target(id, { attachments: [{ name: 'a.txt', sha256, size }] }));
  writeFileSync(join(x.f.dir.blobs, sha256), 'two a month');
  await assert.rejects(send(x, a), notSent);
  assert.deepEqual([x.mails.writes(), x.mails.taken], [[], []]);
});

both(
  'mail.allow: without the right nothing goes, reading goes on, and one tap gives it',
  async (x, p, id) => {
    const t = target(id);
    const { sender } = x.mailPort;
    assert.equal(await sender.canSend(t), 'out_of_scope');
    await assert.rejects(send(x, actionOf(x, t)), notSent);
    const write =
      p === 'google'
        ? 'https://www.googleapis.com/auth/gmail.modify'
        : 'https://graph.microsoft.com/Mail.Send';
    // The box for it was left empty at the provider: what worked goes on.
    await assert.rejects(allow(x, p, id, [write]));
    assert.equal(await sender.canSend(t), 'out_of_scope');
    x.box(sam).put({ subject: 'Lunch' });
    assert.equal(mailsOf(await x.alone('search', { query: { subject: 'lunch' } })).length, 1);
    assert.deepEqual(x.mails.taken, []);

    await allow(x, p, id);
    assert.equal(await sender.canSend(t), 'ok');
    assert.deepEqual(x.mails.taken, [], 'to allow it sends nothing');
    await send(x, actionOf(x, t));
    assert.equal(x.mails.taken.length, 1);
  },
);

both(
  'mail.switch: off, nothing leaves whatever was approved, and what has gone is still found',
  async (x, p, id) => {
    await allow(x, p, id);
    const { sender } = x.mailPort;
    const went = actionOf(x, target(id));
    await send(x, went);
    x.may(id, 'sends', false);
    assert.equal(await sender.canSend(target(id)), 'switched_off');
    // It was looked at while it was on, and only the hand-over is left.
    await assert.rejects(send(x, actionOf(x, target(id), 'act_01JZ0000000000000000000002')), notSent);
    assert.equal(x.mails.taken.length, 1);
    assert.equal((await readBack(x, went))?.level, 'read_back');
    // The switch of one account says nothing of another, and the other switch nothing of this one.
    x.may(id, 'starts_work');
    x.may(await x.link(p === 'google' ? 'microsoft' : 'google', sam), 'sends');
    assert.equal(await sender.canSend(target(id)), 'switched_off');
    // Whoever can write in the database has not signed.
    const item = { kind: 'thing_setting', key: mailKey(id, 'sends'), value: true, at: x.clock.now() };
    x.tx((tx) => putItem(tx, { ...item, signature: null }));
    assert.equal(await sender.canSend(target(id)), 'switched_off');
    x.may(id, 'sends');
    assert.equal(await sender.canSend(target(id)), 'ok');
  },
);

both('mail.switch_during_send: switched off while the line is laid, nothing leaves', async (x, p, id) => {
  await allow(x, p, id);
  const { names } = x.web.net;
  const found = names.get(HOSTS[p]);
  const places = Array.isArray(found) ? found : assert.fail('nobody is there');
  let isNext = false;
  // The service says whose mailbox it is, and the very next line to it is that of the mail.
  x.mails.before = () => Promise.resolve(void (isNext = true));
  names.set(HOSTS[p], () => {
    if (isNext) x.may(id, 'sends', false);
    return places;
  });
  await assert.rejects(send(x, actionOf(x, target(id))), notSent);
  assert.deepEqual([isNext, x.mails.writes(), x.mails.taken], [true, [], []]);
  names.set(HOSTS[p], places);
  x.may(id, 'sends');
  await send(x, actionOf(x, target(id), 'act_01JZ0000000000000000000002'));
  assert.equal(x.mails.taken.length, 1);
});

both('mail.pause_during_send: a paused account sends nothing and is asked nothing', async (x, p, id) => {
  await allow(x, p, id);
  const a = actionOf(x, target(id));
  x.mails.before = async (one) => {
    if (one.path !== '/send') return;
    x.mails.before = () => Promise.resolve();
    // It takes the mail while the owner pauses the account.
    await x.route('POST /accounts/{id}/pause', { params: { id } });
  };
  const said = await send(x, a).then(
    () => 'sent',
    (e: unknown) => (notSent(e) ? 'not sent' : 'nobody knows'),
  );
  assert.notEqual(said, 'not sent');
  const n = x.mails.asked.length;
  assert.equal(await readBack(x, a), null);
  await assert.rejects(send(x, a), notSent);
  assert.equal(x.mails.asked.length, n);
});

both('mail.facts: who the thread knows, and who is proved to have written in it', async (x, p, id) => {
  const box = x.box(sam);
  const now = x.clock.now();
  box.put({ id: 'm-1', thread: 't-1', at: now - 3000, headers: proofLines(p, 'firm.example') });
  box.put({ id: 'm-2', thread: 't-1', at: now - 2000, from: 'Eve <eve@bad.example>' });
  box.put({
    ...{ id: 'm-3', thread: 't-1', at: now - 1000, headers: proofLines(p, 'firm.example') },
    ...{ to: [sam.email, 'kim@x.example'], cc: ['lee@x.example'], replyTo: 'other@bad.example' },
  });
  const replyTo = { threadId: 't-1', messageId: 'm-3' };
  const facts = await inTime(x, x.mailPort.factsOf(target(id, { replyTo })));
  assert.deepEqual(
    [facts.repliedTo, facts.threadPeople, facts.destination],
    [[DANA], [DANA, 'kim@x.example', 'lee@x.example'], `${id}/t-1`],
  );
  const fresh = await inTime(x, x.mailPort.factsOf(target(id)));
  assert.deepEqual([fresh.repliedTo, fresh.threadPeople, fresh.destination], [[], undefined, null]);
});

// -- A mailbox with a server of its own

const ADDRESS = ['sam.doe', 'icloud.com'].join('@');
const PASSWORD = 'abcd-efgh-ijkl-mnop';
interface Cloud {
  x: MailTest;
  imap: FakeImap;
  smtp: FakeSmtp;
  box: MailBox;
  id: string;
}
async function cloud(t: TestContext): Promise<Cloud> {
  const x = await mailStart(t);
  const [imap, smtp] = [await startImap(t, x.web), await startSmtp(t, x.web)];
  const box = new MailBox({ ...sam, id: 'person-cloud', email: ADDRESS });
  imap.now = () => x.clock.now();
  imap.users.set('sam.doe', { password: PASSWORD, box });
  smtp.users.set(ADDRESS, PASSWORD);
  const { id } = await x.add('imap_mail', { space: 'work' });
  await x.enter(id, { address: ADDRESS, password: PASSWORD });
  await inTime(x, x.check(id));
  await caughtUp(x, id);
  x.may(id, 'sends');
  return { x, imap, smtp, box, id };
}
const appends = (c: Cloud): string[] => c.imap.said.filter((s) => s.startsWith('APPEND'));

test('imap.send: the mail goes out once, and one copy stands where the server keeps none', async (t) => {
  const c = await cloud(t);
  const { x, smtp, box, id } = c;
  box.put({ id: 'm-1', at: x.clock.now() });
  const [found] = mailsOf(await x.alone('search', { query: { subject: 'offer' } }));
  const { threadId, messageId } = found?.['ref'] as { threadId: string; messageId: string };
  const replyTo = { threadId, messageId };
  const a = actionOf(x, target(id, { bcc: ['ann@y.example'], replyTo }));
  assert.equal(await inTime(x, x.mailPort.sender.canSend(target(id))), 'ok');
  assert.equal((await send(x, a)).level, 'submitted');
  assert.deepEqual([smtp.taken.length, smtp.taken[0]?.to], [1, [DANA, 'ann@y.example']]);
  assert.equal(appends(c).length, 0, 'the server gets the time to file its own');
  await inTime(
    x,
    until('there is a copy', () => box.mails.some((m) => m.folder === 'sent')),
  );
  const copy = box.mails.find((m) => m.folder === 'sent');
  assert.deepEqual([copy?.text, copy?.subject, appends(c).length], [TEXT, 'The key', 1]);
  // Who got it unseen stands in the copy of the owner alone.
  assert.equal(copy === undefined ? undefined : lineIn(copy.headers, 'bcc'), 'ann@y.example');
  assert.doesNotMatch(smtp.taken[0]?.raw.toString('latin1') ?? '', /ann@y|x-action-ref/i);
  const back = await readBack(x, a);
  assert.deepEqual([back?.level, back?.ref['providerThreadId']], ['read_back', replyTo.threadId]);
  assert.deepEqual(
    c.imap.writes().filter((s) => !s.startsWith('APPEND')),
    [],
  );
});

test('imap.send: a server that files its own copy gets no second one, and a lost copy is no lost mail', async (t) => {
  const c = await cloud(t);
  const { x, smtp, box, id } = c;
  await send(x, actionOf(x, target(id)));
  const raw = smtp.taken[0]?.raw.toString('latin1') ?? '';
  const mark = /^Message-ID: (.*)$/m.exec(raw)?.[1]?.trim() ?? '';
  box.sent({ at: x.clock.now(), headers: [['Message-ID', mark]] });
  await inTime(x, new Promise((resolve) => x.clock.setTimer(60_000, () => resolve(null))));
  assert.deepEqual(appends(c), []);

  c.imap.instead.push({ when: /^APPEND/, say: '{tag} NO [OVERQUOTA] full\r\n' });
  const second = actionOf(x, target(id), 'act_01JZ0000000000000000000002');
  assert.equal((await send(x, second)).level, 'submitted');
  await inTime(
    x,
    until('it was tried', () => appends(c).length === 1),
  );
  await inTime(x, new Promise((resolve) => x.clock.setTimer(60_000, () => resolve(null))));
  assert.deepEqual([appends(c).length, smtp.taken.length], [1, 2]);
});

test('imap.send: a long subject and a long name of a file arrive as they were approved', async (t) => {
  const { x, smtp, id } = await cloud(t);
  for (const [n, each] of LONG.entries()) {
    const target = await shown(x, id, each);
    await send(x, actionOf(x, target, `act_01JZ000000000000000000000${n}`));
    const mail = arrived(smtp.taken[n]?.raw.toString('latin1') ?? '');
    assert.deepEqual([asSent(mail).subject, mail.files[0]?.name], each);
    assert.ok(areShort(mail.raw));
  }
});

test('imap.send: whoever signs in between a send and its copy gets no mail of the one before', async (t) => {
  const c = await cloud(t);
  const { x, smtp, id } = c;
  await send(x, actionOf(x, target(id)));
  const root = x.account(id).connection?.suite ?? id;
  x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1 WHERE id = ?').run([root]));
  await inTime(x, new Promise((resolve) => x.clock.setTimer(60_000, () => resolve(null))));
  assert.deepEqual([smtp.taken.length, appends(c)], [1, []]);
});

test('mail.switch_during_send: a server of mail that signs in and hears the readers while it is switched off gets no mail', async (t) => {
  const { x, smtp, id } = await cloud(t);
  for (const [n, when] of [/^EHLO/, /^AUTH/, /^MAIL/, /^RCPT/, /^DATA/].entries()) {
    smtp.hears = (what) => {
      if (when.test(what)) x.may(id, 'sends', false);
    };
    await assert.rejects(send(x, actionOf(x, target(id), `act_01JZ000000000000000000001${n}`)), notSent);
    assert.deepEqual(smtp.taken, [], String(when));
    smtp.hears = () => undefined;
    x.may(id, 'sends');
  }
  // After its last line it is as ever: what the server said counts, and without an answer nobody knows.
  smtp.hears = (what) => {
    if (what === 'the mail') x.may(id, 'sends', false);
  };
  await send(x, actionOf(x, target(id), 'act_01JZ0000000000000000000020'));
  x.may(id, 'sends');
  smtp.instead.push({ when: /^the mail$/, say: null });
  await assert.rejects(send(x, actionOf(x, target(id), 'act_01JZ0000000000000000000021')), nobodyKnows);
  assert.equal(smtp.taken.length, 2);
});

test('imap.send: a service of which nobody knows where it takes mail in cannot send', async (t) => {
  const { x, box } = await cloud(t);
  const { id } = await x.add('imap_mail', { space: 'work' });
  const own = await startImap(t, x.web, 'mail.own.example.com');
  own.users.set('sam@own.example.com', { password: PASSWORD, box });
  await x.enter(id, { address: 'sam@own.example.com', password: PASSWORD, server: 'mail.own.example.com' });
  await inTime(x, x.check(id));
  await caughtUp(x, id);
  x.may(id, 'sends');
  assert.equal(await inTime(x, x.mailPort.sender.canSend(target(id))), 'unsupported');
  await assert.rejects(send(x, actionOf(x, target(id))), notSent);
});
