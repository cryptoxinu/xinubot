import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { refused } from '../support/connections-start.ts';
import { ADDRESS, PASSWORD, cloud, cloudTest } from '../support/mail-cloud.ts';
import { factsOf, mailsOf, textOf } from '../support/mail-start.ts';
import { MailWatch } from '../support/mail-watch.ts';
import { inTime } from '../support/mcp-start.ts';

const DAY = 24 * 60 * 60_000;
const DANA = 'dana@firm.example';

const subjects = (all: readonly JsonObject[]): unknown[] => all.map((m) => m['subject']);
const refOf = (m: JsonObject | undefined): JsonObject => m?.['ref'] as JsonObject;

test('imap.connect: an address and an app password are enough, and a wrong one is told as such', async (t) => {
  const { x, imap, box, connect } = await cloud(t);
  box.put({ subject: 'Your sign-in code is 482913', at: x.clock.now() });
  const wrong = await x.add('imap_mail', { space: 'work' });
  await x.enter(wrong.id, { address: ADDRESS, password: 'not-this-one' });
  await assert.rejects(inTime(x, x.check(wrong.id)), refused('key_rejected'));
  // The two forms of the name, each once.
  assert.equal(imap.said.filter((s) => s === 'LOGIN').length, 2);
  // An address that does not tell its server: what was typed stays, and the server is added.
  await x.enter(wrong.id, { address: 'sam@own-domain.example', password: PASSWORD });
  await assert.rejects(inTime(x, x.check(wrong.id)), refused('key_missing'));
  imap.users.set('sam@own-domain.example', { password: PASSWORD, box });
  await x.enter(wrong.id, { server: 'imap.mail.me.com' });
  const said = await inTime(x, x.check(wrong.id));
  assert.ok(said.status === 'connected', JSON.stringify(said));
  assert.match(JSON.stringify(said), /Your sign-in code is \[removed/);
  assert.equal((await x.view(wrong.id)).label, 'sam@own-domain.example');

  const id = await connect();
  const { address, ownAddresses, backend } = x.account(id).config;
  assert.deepEqual([address, ownAddresses, backend], [ADDRESS, [ADDRESS], 'imap']);
  assert.deepEqual(imap.writes(), []);
  assert.ok(!x.written().includes(PASSWORD));
  // A server that is not on the internet is none.
  for (const server of ['127.0.0.1', 'localhost', ['router', 'local'].join('.'), 'a b']) {
    const { id: near } = await x.add('imap_mail', { space: 'work' });
    await x.enter(near, { address: 'sam@third.example', password: PASSWORD, server });
    await assert.rejects(
      inTime(x, x.check(near)),
      refused(server.startsWith('router') ? 'server_unreachable' : 'key_missing'),
      server,
    );
  }
});

cloudTest(
  'imap.waiting_pages: the older messages of the same sender are read too',
  async ({ x, box, imap }, id) => {
    const now = x.clock.now();
    const from = 'kim@other.example';
    const before = imap.said.length;
    box.put({ id: 'outside', from, at: now - 120 * DAY, text: 'Is this a bot?' });
    box.put({ id: 'early', from, at: now - 60 * DAY, text: 'Are you a bot?' });
    for (let n = 0; n < 21; n += 1)
      box.put({ id: 'note-' + n, from, thread: 'note-0', at: now - (n + 1) * DAY, text: 'More mail.' });
    const account = { id, kind: 'mail', label: x.account(id).label };
    // All of it is wanted here, and a look ends after 3.5 seconds.
    const found = await inTime(
      x,
      Promise.resolve(x.mailPort.threads.waiting?.(account, [from])),
      undefined,
      5,
    );
    const commands = imap.said.slice(before);
    assert.ok(commands.length <= 160);
    assert.equal(found?.length, 22, commands.join('\n'));
    assert.equal(commands.filter((s) => s.startsWith('LIST ')).length, 1);
    assert.equal(commands.filter((s) => s.startsWith('UID FETCH') && s.includes('BODY.PEEK[1]')).length, 3);
    assert.equal(found?.[0]?.text.trim(), 'Are you a bot?');
  },
);

cloudTest('imap.search: by each field, over the mailboxes that are read', async ({ x, box }, id) => {
  const day = Date.UTC(2026, 11, 10);
  const at = (n: number): number => day + n * DAY;
  box.put({ subject: 'Lunch', text: 'Shall we eat at the harbour in Köln?', at: at(0), folder: 'archive' });
  box.put({ subject: 'The offer', from: 'Kim Lee <kim@other.example>', text: 'Ten percent.', at: at(1) });
  box.put({
    ...{ subject: 'The contract', at: at(2), cc: ['Ann <ann@firm.example>'] },
    files: [{ name: 'contract.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }],
  });
  box.sent({ subject: 'Re: The offer', to: ['Kim Lee <kim@other.example>'], text: 'Twelve.', at: at(3) });
  for (const folder of ['drafts', 'spam', 'bin'] as const)
    box.put({ subject: `An offer in ${folder}`, folder, at: at(4) });
  const w = await x.atWork();
  const find = async (query: JsonObject): Promise<unknown[]> =>
    subjects(mailsOf(await x.tool(w, 'search', { account: id, query })));
  assert.deepEqual(await find({ text: 'offer' }), ['Re: The offer', 'The offer']);
  assert.deepEqual(await find({ text: 'harbour Köln' }), ['Lunch']);
  assert.deepEqual(await find({ from: 'kim@other.example' }), ['The offer']);
  assert.deepEqual(await find({ to: 'kim@other.example' }), ['Re: The offer']);
  assert.deepEqual(await find({ to: 'ann@firm.example' }), ['The contract']);
  assert.deepEqual(await find({ subject: 'contract' }), ['The contract']);
  assert.deepEqual(await find({ after: '2026-12-12' }), ['Re: The offer', 'The contract']);
  assert.deepEqual(await find({ hasAttachment: true }), ['The contract']);
  assert.deepEqual(await find({ label: 'archive' }), ['Lunch']);
  // A word that would be a command in another place finds nothing and does nothing.
  assert.deepEqual(await find({ text: '"x\r\ny2 STORE 1:* +FLAGS (\\Deleted)"' }), []);
  const [first] = mailsOf(await x.tool(w, 'search', { query: { subject: 'offer', from: 'kim' } }));
  assert.deepEqual([first?.['from'], first?.['snippet']], ['Kim Lee <kim@other.example>', 'Ten percent.']);
});

cloudTest(
  'imap.checked: that a check failed is told where the mail itself says so, and nobody is proved',
  async ({ x, box }, id) => {
    const at = x.clock.now() - DAY;
    const result = (said: string): [string, string][] => [
      ['Authentication-Results', `mx.mail.example; dmarc=${said} header.from=firm.example`],
    ];
    box.put({ subject: 'Failed', at, headers: result('fail') });
    // Whoever sends a mail can write this line, too.
    box.put({ subject: 'Passed', at, headers: result('pass') });
    box.put({ subject: 'Unsaid', at });
    const w = await x.atWork();
    for (const [subject, proved] of Object.entries({ Failed: 'fail', Passed: 'none', Unsaid: 'none' })) {
      const [m] = mailsOf(await x.tool(w, 'search', { account: id, query: { subject } }));
      const one = await x.tool(w, 'read', { ref: refOf(m) });
      assert.equal((factsOf(one)['mail'] as JsonObject)['senderProved'], proved, subject);
    }
  },
);

cloudTest(
  'imap.thread: a mail, its thread over two mailboxes, and its files',
  async ({ x, box, imap }, id) => {
    const now = x.clock.now();
    const [data, more] = [Buffer.from('%PDF of the offer'), { subject: 'Re: The offer' }];
    box.put({ id: 'o-1', subject: 'The offer', text: 'Ten percent.', at: now - 5 * DAY });
    box.sent({ id: 'o-2', thread: 'o-1', ...more, text: 'Twelve?', at: now - 4 * DAY });
    box.put({
      ...{ id: 'o-3', thread: 'o-1', ...more, html: '<p>Eleven.</p>', at: now - 3 * DAY },
      files: [{ name: 'Grüße.pdf', type: 'application/pdf', data }],
    });
    box.put({ id: 'o-4', thread: 'o-1', ...more, text: 'Away', folder: 'bin', at: now - 2 * DAY });
    // It names the first mail and belongs to another thread.
    box.put({
      ...{ id: 'p-1', subject: 'Another matter', text: 'Elsewhere', at: now - DAY },
      headers: [['References', '<other@mail.example> <o-1@mail.example>']],
    });
    const w = await x.atWork();
    const [last] = mailsOf(
      await x.tool(w, 'search', { account: id, query: { subject: 'Re: The offer', from: 'dana' } }),
    );
    const thread = await x.tool(w, 'thread', { ref: refOf(last) });
    assert.deepEqual(
      mailsOf(thread).map((m) => m['sent']),
      [false, true, false],
    );
    assert.match(textOf(thread), /Ten percent[\s\S]*Twelve\?[\s\S]*Eleven/);
    assert.doesNotMatch(textOf(thread), /Away|Elsewhere/);
    const one = await x.tool(w, 'read', { ref: refOf(last) });
    const [file] = (factsOf(one)['mail'] as JsonObject)['attachments'] as { id: string; name: string }[];
    assert.equal(file?.name, 'Grüße.pdf');
    const saved = await x.tool(w, 'read', { ref: refOf(last), saveAttachments: [file.id] });
    assert.ok(saved.isError !== true, textOf(saved));
    assert.equal(
      x.read((r) => r.prepare("SELECT size FROM blobs WHERE media_type = 'application/pdf'").get([]))?.[
        'size'
      ],
      data.length,
    );
    // An id that is none, one of another mailbox, and one from before the server gave new numbers.
    const { messageId, threadId } = refOf(last) as Record<string, string>;
    for (const id2 of ['1', '../x', `${String(messageId)}9`, String(messageId).replace(/\.\d+\./, '.1.')]) {
      const said = await x.alone('read', { ref: { account: id, threadId: threadId ?? '', messageId: id2 } });
      assert.match(textOf(said), /not_found|no such mail/, id2);
    }
    imap.validity += 1;
    assert.match(textOf(await x.alone('read', { ref: refOf(last) })), /not_found|no such mail/);
  },
);

cloudTest('imap.news: a new mail is told once, also when the server has numbered all anew', async (c, id) => {
  const { x, imap, box } = c;
  const w = new MailWatch(x, id);
  await w.look();
  assert.equal(w.got.length, 0);
  box.put({ subject: 'First', at: x.clock.now() });
  box.sent({ subject: 'Of the owner', at: x.clock.now() });
  await w.look();
  await w.look();
  assert.equal(w.got.length, 1);
  imap.validity += 1;
  const second = box.put({ subject: 'Second', at: x.clock.now() });
  await w.look();
  await w.look();
  assert.equal(w.got.length, 2);
  assert.match(w.got[1]?.key ?? '', new RegExp(`\\.${imap.validity}\\.${imap.uidOf(box, second)}$`));
  // Nobody is proved there yet, so a filter by the sender finds nobody.
  const dana = new MailWatch(x, id, [{ field: 'from', op: 'equals', value: DANA }]);
  await dana.look();
  box.put({ at: x.clock.now() });
  await dana.look();
  assert.equal(dana.got.length, 0);
});

cloudTest(
  'imap.news: a mail from the time while it was off starts nothing when it is moved later',
  async (c, id) => {
    const { x, box } = c;
    // It came in and was put away before the owner switched it on. A server gives it a new number each time it is moved.
    const old = box.put({ subject: 'While it was off', at: x.clock.now() });
    box.move(old, 'archive');
    await x.clock.advance(60_000);
    const w = new MailWatch(x, id);
    await w.look();
    box.move(old, 'inbox');
    await w.look();
    await w.look();
    assert.deepEqual(w.ids(), []);
    box.put({ subject: 'While it is on', at: x.clock.now() });
    await w.look();
    assert.equal(w.got.length, 1);
  },
);

cloudTest('imap.holds: a mail that is moved while its work waits is the same one still', async (c, id) => {
  const { x, imap, box } = c;
  const w = new MailWatch(x, id);
  await w.look();
  // Two more with the same Message-ID, which a sender chooses, and with other times.
  const headers: [string, string][] = [['Message-ID', '<same@sender.example>']];
  const now = x.clock.now();
  const [, mail] = [now, now + 3000, now + 6000].map((at) => box.put({ subject: 'The key', at, headers }));
  await w.look();
  const [, firing] = w.got;
  assert.ok(mail !== undefined && firing !== undefined && w.got.length === 3);
  const confirm = () =>
    inTime(x, w.source.confirm?.(w.watch, [firing.key], new AbortController().signal) ?? assert.fail());
  assert.deepEqual(await confirm(), { keys: [firing.key], as: {} }, 'it lies where it was');
  // The owner puts it away and back, and the server gives it a new number each time.
  box.move(mail, 'archive');
  box.move(mail, 'inbox');
  await x.restart();
  const { keys, as = {} } = await confirm();
  assert.deepEqual(keys, [firing.key]);
  const event = as[firing.key] as { itemId?: string } | undefined;
  assert.match(
    event?.itemId ?? '',
    new RegExp(`\\.${imap.uidOf(box, mail)}$`),
    'the work reads this very one',
  );
  await w.look();
  assert.equal(w.got.length, 3, 'and it is no new mail');
  box.move(mail, 'bin');
  assert.deepEqual((await confirm()).keys, [], 'whoever throws it away wants nothing done about it');
});

cloudTest('imap.drafting: to whom and how the owner writes', async ({ x, box }, id) => {
  const now = x.clock.now();
  const account = { id, kind: 'mail', label: ADDRESS };
  box.sent({ at: now - 9 * DAY, to: [`Dana <${DANA}>`], text: 'See you at nine.' });
  box.sent({ at: now - 8 * DAY, to: [`Dana <${DANA}>`], cc: ['kim@other.example'], text: 'To both' });
  box.sent({ at: now - 500 * DAY, to: [DANA], text: 'Of old' });
  box.put({ id: 'q-1', at: now - DAY, subject: 'The key', replyTo: 'Dana <dana@firm-mail.example>' });
  const { threads, targets, people } = x.mailPort;
  assert.deepEqual(await inTime(x, threads.ownLast(account, [DANA])), ['See you at nine.']);
  assert.deepEqual(await inTime(x, people.top(account, now - 90 * DAY, 5)), [
    { handle: DANA, name: 'Dana', count: 2 },
    { handle: 'kim@other.example', name: null, count: 1 },
  ]);
  const w = await x.atWork();
  const [mail] = mailsOf(await x.tool(w, 'search', { account: id, query: { subject: 'key' } }));
  const thread = refOf(mail) as { channel: string; account: string } & Record<string, string>;
  assert.equal((await inTime(x, threads.excerpt(thread, 500))).newest.own, false);
  assert.deepEqual(await inTime(x, targets.answersTo(thread)), ['dana@firm-mail.example']);
  assert.equal(await inTime(x, targets.signature(account)), null);
});

cloudTest(
  'imap.trouble: a line that breaks is tried again, and a password that is gone is one card',
  async (c, id) => {
    const { x, imap, box } = c;
    box.put({ subject: 'The key', at: x.clock.now() });
    const search = () => x.alone('search', { account: id, query: { subject: 'key' } });
    for (const say of [null, '* BAD ((((\r\n', '* 1 FETCH ("without an end\r\n']) {
      imap.instead.push({ when: /^UID SEARCH/, say });
      const said = await search();
      if (say === null) assert.deepEqual(subjects(mailsOf(said)), ['The key']);
      else assert.ok(said.isError === true || mailsOf(said).length <= 1);
    }
    // One of each connection is closed again.
    for (let n = 0; n < 100 && imap.open > 0; n += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(imap.open, 0);
    assert.ok(imap.most <= 3, `${imap.most} at once`);
    imap.users.clear();
    const w = await x.atWork();
    const waits = await x.tool(w, 'search', { account: id, query: { subject: 'key' } });
    assert.equal(waits.wait?.needs, 'sign_in', textOf(waits));
    assert.equal(x.account(id).state, 'needs_sign_in');
    // It is not tried again and again, which would lock the owner out there.
    const n = imap.said.length;
    await x.clock.advance(60_000);
    assert.ok(imap.said.length - n <= 2, imap.said.slice(n).join());
  },
);

cloudTest(
  'imap.files: the files of the mails that fit, by what the server says of them and by no part of them',
  async ({ x, imap, box }, id) => {
    const now = x.clock.now();
    const data = Buffer.from('%PDF the lease');
    const put = (subject: string, name: string, at: number, folder: 'inbox' | 'bin' = 'inbox'): void =>
      void box.put({ subject, at, folder, files: [{ name, type: 'application/pdf', data }] });
    put('The lease', 'Lease.pdf', now - DAY);
    put('Lease of old', 'Lease 2020.pdf', now - 30 * DAY);
    put('The lease again', 'Lease away.pdf', now - DAY, 'bin');
    box.put({ subject: 'The lease', text: 'Without a file.', at: now });
    const mail = x.mailPort.connector;
    const a = x.account(id);
    const before = imap.said.length;
    const files = await inTime(x, mail.attachments(a, { text: 'lease' }, 20));
    assert.deepEqual(
      files.map((f) => [f.name, f.subject, f.sent]),
      [
        ['Lease.pdf', 'The lease', false],
        ['Lease 2020.pdf', 'Lease of old', false],
      ],
    );
    const [one] = files;
    assert.ok(one !== undefined);
    assert.deepEqual(await inTime(x, mail.attachment(a, one.ref, one.id)), one);
    assert.equal(await inTime(x, mail.attachment(a, one.ref, '9')), null);
    assert.doesNotMatch(
      imap.said.slice(before).join('\n'),
      /BODY\.PEEK\[[\d.]+\]/,
      'a part of a mail was read',
    );
  },
);

cloudTest(
  "imap.leave_list: what a mail says of itself there is nobody's word, so no way to leave is offered",
  async ({ x, box }, id) => {
    // As Google and as Microsoft would write it, for a list whose own signature covers both lines.
    for (const results of [
      'mx.google.com; dkim=pass header.i=@example.com header.s=s1 header.b=AbCd1234; dmarc=pass header.from=example.com',
      'spf=pass; dkim=pass (signature was verified) header.d=example.com;dmarc=pass action=none header.from=example.com',
    ]) {
      const subject = `News ${results.length}`;
      box.put({
        ...{ from: 'The firm <news@example.com>', subject, at: x.clock.now() },
        headers: [
          ['Authentication-Results', results],
          [
            'DKIM-Signature',
            'v=1; a=rsa-sha256; d=example.com; s=s1; h=from:list-unsubscribe:list-unsubscribe-post; bh=eA==; b=AbCd1234efgh',
          ],
          ['List-Id', '"News of the firm" <news.example.com>'],
          ['List-Unsubscribe', '<https://news.example.com/leave?u=1>'],
          ['List-Unsubscribe-Post', 'List-Unsubscribe=One-Click'],
        ],
      });
      const [found] = mailsOf(await x.alone('search', { account: id, query: { subject } }));
      const read = factsOf(await x.alone('read', { ref: refOf(found) }))['mail'] as JsonObject;
      assert.deepEqual(read['list'], { name: 'News of the firm', canLeave: false });
      const c = await x.alone('leave_list', { ref: refOf(found) });
      assert.deepEqual([c.code, c.wait], ['unsupported', undefined], textOf(c));
    }
    assert.ok(x.web.asked.every((a) => a.host !== 'news.example.com'));
  },
);
