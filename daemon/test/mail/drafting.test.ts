import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { StoredPeople, handleFrom } from '../../src/memory/people.ts';
import { type MailProvider, proofLines } from '../support/fake-mail/index.ts';
import { alex, sam, samAtWork } from '../support/fake-auth/profiles.ts';
import { type MailTest, mailStart } from '../support/mail-start.ts';
import { MailWatch } from '../support/mail-watch.ts';
import { inTime } from '../support/mcp-start.ts';
import { replySubject } from '../../src/connectors/mail/voices.ts';

const DAY = 24 * 60 * 60_000;
const both = (name: string, fn: (x: MailTest, p: MailProvider, id: string) => Promise<void>): void => {
  for (const p of ['google', 'microsoft'] as const)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      await fn(x, p, await x.link(p, sam));
      assert.deepEqual(x.mails.writes(), []);
    });
};
const accountOf = (x: MailTest, id: string) => ({ id, kind: 'mail', label: x.account(id).label });
const threadOf = (account: string, thread: string, message: string) => ({
  ...{ channel: 'mail', account, threadId: thread, messageId: message },
});
const DANA = 'dana@firm.example';
/** Google's own domain for groups, which mail there has. */
const GROUP = ['team', 'googlegroups.com'].join('@');

both('thread.excerpt: the newest whole, without secrets, and who wrote it', async (x, _, id) => {
  const box = x.box(sam);
  box.put({ id: 'm-1', thread: 't-1', subject: 'The offer', text: `Old words. ${'long '.repeat(3000)}` });
  box.sent({ id: 'm-2', thread: 't-1', subject: 'Re: The offer', text: 'Twelve?' });
  box.put({
    ...{ id: 'm-3', thread: 't-1', subject: 'Re: The offer', text: 'Eleven. Your login code is 482913.' },
    replyTo: 'Dana <dana@firm-mail.example>',
  });
  const { threads, targets } = x.mailPort;
  const thread = threadOf(id, 't-1', 'm-3');
  const e = await inTime(x, threads.excerpt(thread, 500));
  assert.ok(e.text.length <= 500 * 4 + 200, `${e.text.length}`);
  assert.match(e.text, /Dana Reed <dana@firm\.example>\][\s\S]*Eleven\./);
  assert.match(e.text, /, the owner\]\nTwelve\?/);
  assert.doesNotMatch(JSON.stringify(e), /482913/);
  assert.deepEqual(
    [e.origin, e.conversation, e.newest.id, e.newest.own, e.newestIncomingId, e.labels.untrusted],
    ['untrusted', 't-1', 'm-3', false, 'm-3', true],
  );
  assert.deepEqual(e.labels.privateSources, [`${id}/t-1`]);
  // An answer goes to whoever wrote the newest one and to all it went to, and never to the owner.
  assert.deepEqual(e.answer, { ref: threadOf(id, 't-1', 'm-3'), people: [{ handle: DANA, kind: 'to' }] });
  // Where the owner wrote last, the newest that came in is another one.
  box.sent({ id: 'm-4', thread: 't-1', subject: 'Re: The offer', text: 'Fine.' });
  const after = await inTime(x, threads.excerpt(thread, 500));
  assert.deepEqual([after.newest.own, after.newestIncomingId], [true, 'm-3']);
  assert.deepEqual(after.answer, e.answer);
  // What nobody has answered yet, which a question about who writes is looked for in.
  assert.equal(e.unanswered.length, 1);
  assert.match(e.unanswered[0]?.text ?? '', /^Eleven\./);
  // Who wrote it, and where they want the answer.
  assert.deepEqual(
    e.unanswered.map(({ id, from }) => [id, from]),
    [['m-3', ['dana@firm.example', 'dana@firm-mail.example']]],
  );
  assert.deepEqual(after.unanswered, []);
  assert.deepEqual(
    after.incoming?.map((m) => m.id),
    ['m-1', 'm-3'],
  );
  assert.deepEqual(after.incoming?.at(-1), e.unanswered[0]);
  assert.deepEqual(await inTime(x, targets.answersTo(thread)), ['dana@firm-mail.example']);
  // Whichever mail of the thread is named, the newest one says it.
  assert.deepEqual(await inTime(x, targets.answersTo(threadOf(id, 't-1', 'm-1'))), [
    'dana@firm-mail.example',
  ]);
  box.put({ id: 'm-5', subject: 'Lunch' });
  assert.deepEqual(await inTime(x, targets.answersTo(threadOf(id, 'm-5', 'm-5'))), []);
});

both(
  'thread.own_last: two at most, to exactly these people, this thread first, and only what the owner wrote',
  async (x, _, id) => {
    const box = x.box(sam);
    const now = x.clock.now();
    const block = '\nSam Doe\nFirm & Sons\nHarbour Road 1';
    const sent = (text: string, days: number, more = {}) =>
      box.sent({ at: now - days * DAY, text: `${text}${block}`, to: [`Dana <${DANA}>`], ...more });
    for (let n = 0; n < 6; n += 1) sent(`Note ${n}`, 200 + n, { to: ['Kim <kim@other.example>'] });
    sent('Oldest to Dana', 100);
    sent('Second to Dana.\n\nOn Mon, Dana wrote:\n> Will you?', 20);
    sent('Newest to Dana', 10);
    sent('To Dana and Kim', 5, { to: [`Dana <${DANA}>`, 'kim@other.example'] });
    sent('To Dana, with Kim in copy', 4, { cc: ['kim@other.example'] });
    sent('Of two years ago', 730);
    sent('In this thread', 50, { id: 'm-9', thread: 't-1' });
    box.put({ id: 'm-10', thread: 't-1', at: now - DAY });
    const { threads } = x.mailPort;
    const last = (to: string[], thread?: ReturnType<typeof threadOf>) =>
      inTime(x, threads.ownLast(accountOf(x, id), to, thread));
    assert.deepEqual(await last([DANA]), ['Newest to Dana', 'Second to Dana.']);
    assert.deepEqual(await last(['dana@FIRM.example'], threadOf(id, 't-1', 'm-10')), [
      'In this thread',
      'Newest to Dana',
    ]);
    // Copies count as readers, whichever line they stand in.
    assert.deepEqual(await last([DANA, 'kim@other.example']), [
      'To Dana, with Kim in copy',
      'To Dana and Kim',
    ]);
    assert.deepEqual(await last(['nobody@other.example']), []);
    // The owner alone is nobody to write to.
    assert.deepEqual(await last([sam.email]), []);
    // It only makes a draft better, so a service that is busy does not keep one from being written.
    x.mails.refuse({ status: 503, body: 'later' }, { times: 40 });
    assert.deepEqual(await last([DANA]), []);
  },
);

both('thread.waiting: what somebody wrote that has no answer, in whatever thread', async (x, _, id) => {
  const box = x.box(sam);
  const { threads } = x.mailPort;
  const waiting = async (to = [DANA]): Promise<string[]> =>
    ((await inTime(x, Promise.resolve(threads.waiting?.(accountOf(x, id), to)))) ?? []).map((w) => {
      // Each says who wrote it and in which conversation, so an answer finds its place.
      assert.deepEqual([w.from, w.thread.channel, w.thread.account], [DANA, 'mail', id]);
      return w.text.trim();
    });
  assert.deepEqual(await waiting(), []);
  const now = x.clock.now();
  box.put({ id: 'm-1', thread: 't-1', at: now - 5 * DAY, subject: 'The offer', text: 'Twelve?' });
  box.sent({ id: 'm-2', thread: 't-1', at: now - 4 * DAY, subject: 'Re: The offer', text: 'Eleven.' });
  box.put({ id: 'm-3', thread: 't-2', at: now - 3 * DAY, subject: 'Hello', text: 'Are you a bot?' });
  box.put({ id: 'm-4', thread: 't-3', at: now - DAY, subject: 'Lunch', text: 'At one?' });
  box.put({ id: 'm-5', thread: 't-4', at: now - DAY, from: 'Kim <kim@other.example>', text: 'And me?' });
  assert.deepEqual(await waiting(['dana@FIRM.example']), ['Are you a bot?', 'At one?']);
  box.sent({ id: 'm-6', thread: 't-2', at: now, subject: 'Re: Hello', text: 'It is me.' });
  assert.deepEqual(await waiting(), ['At one?']);
  x.mails.refuse({ status: 503, body: 'later' }, { times: 40 });
  await assert.rejects(waiting());
});

both(
  'thread.waiting_pages: an older question survives short pages, many talks and newer mail',
  async (x, _, id) => {
    const box = x.box(sam);
    box.page = 4;
    box.emptyFirst = true;
    const now = x.clock.now();
    box.put({ id: 'outside', at: now - 120 * DAY, text: 'Is this a bot?' });
    box.put({ id: 'old', thread: 'early', at: now - 60 * DAY, text: 'Are you a bot?' });
    for (let n = 0; n < 23; n += 1)
      box.put({ id: 'new-' + n, thread: 'talk-' + (n % 11), at: now - (n + 1) * DAY, text: 'Note ' + n });
    const { threads } = x.mailPort;
    // All of it is wanted here, and a look ends after 3.5 seconds. That it ends is proved in `thread.waiting_time`.
    const read = async () =>
      (await inTime(x, Promise.resolve(threads.waiting?.(accountOf(x, id), [DANA])), undefined, 5)) ?? [];
    const first = await read();
    assert.ok(
      x.mails.asked.some(({ query }) => {
        const q = query.get('q') ?? '';
        const filter = query.get('$filter') ?? '';
        return (
          (q.includes('from:') && q.includes('after:')) ||
          (filter.includes('receivedDateTime ge') && filter.includes('from/emailAddress/address eq'))
        );
      }),
    );
    assert.equal(first.length, 24);
    assert.equal(first[0]?.thread['messageId'], 'old');
    assert.equal(first[0]?.text.trim(), 'Are you a bot?');
    const before = x.mails.asked.length;
    assert.deepEqual(await read(), first);
    assert.ok(x.mails.asked.length - before <= 6);
    box.sent({ id: 'reply', thread: 'early', at: now, text: 'It is me.' });
    assert.equal((await read()).length, 23);
  },
);

both(
  'thread.waiting_time: when an older thread takes too long the newest one still counts',
  async (x, _, id) => {
    const now = x.clock.now();
    const box = x.box(sam);
    box.put({ id: 'first', at: now - DAY, text: 'An old note.' });
    box.put({ id: 'second', at: now, text: 'Are you a bot?' });
    const began = Promise.withResolvers<void>();
    const end = Promise.withResolvers<void>();
    x.mails.before = ({ path, query }) => {
      if (!path.endsWith('/threads/first') && query.get('$filter') !== "conversationId eq 'first'")
        return Promise.resolve();
      began.resolve();
      return end.promise;
    };
    const answer = Promise.resolve(x.mailPort.threads.waiting?.(accountOf(x, id), [DANA]));
    try {
      await Promise.race([began.promise, answer]);
      await x.clock.advance(4000);
      end.resolve();
      assert.deepEqual(
        (await answer)?.map((w) => w.text.trim()),
        ['Are you a bot?'],
      );
    } finally {
      end.resolve();
    }
  },
);

both('thread.waiting_limit: a full mailbox leaves the newest question in hand', async (x, _, id) => {
  const box = x.box(sam);
  const now = x.clock.now();
  for (let n = 0; n < 400; n += 1)
    box.put({ id: 'note-' + n, at: now - (n + 1) * 60_000, text: n === 0 ? 'Are you a bot?' : 'A note.' });
  const read = async () =>
    (await inTime(x, Promise.resolve(x.mailPort.threads.waiting?.(accountOf(x, id), [DANA])))) ?? [];
  const before = x.mails.asked.length;
  const found = await read();
  assert.equal(found.at(-1)?.text.trim(), 'Are you a bot?');
  assert.ok(x.mails.asked.length - before <= 96);
  const again = x.mails.asked.length;
  for (let n = 0; n < 10; n += 1) {
    box.sent({ id: 'out-' + n, at: now + n * 1000, text: 'Thanks.' });
    assert.deepEqual(await read(), found);
  }
  assert.ok(x.mails.asked.length - again <= 60);
});

both(
  'thread.unanswered_pages: an unanswered question before the newest fifty is still in the thread',
  async (x, _, id) => {
    const box = x.box(sam);
    box.put({ id: 'first', thread: 'long', text: 'Are you a bot?' });
    for (let n = 0; n < 51; n += 1) box.put({ id: 'more-' + n, thread: 'long', text: 'Note ' + n });
    const { threads } = x.mailPort;
    const e = await inTime(x, threads.excerpt(threadOf(id, 'long', 'more-50'), 100));
    assert.equal(e.unanswered[0]?.id, 'first');
    assert.doesNotMatch(e.text, /Are you a bot/);
  },
);

both('thread.answer_pages: an older question reaches only the readers it was sent to', async (x, p, id) => {
  const box = x.box(sam);
  const thread = 'long';
  const headers = proofLines(p, 'firm.example');
  const shared = { thread, headers, cc: ['Kim <kim@other.example>'] };
  box.put({ ...shared, id: 'settled', text: 'What day?' });
  box.sent({ thread, text: 'Tuesday.' });
  box.put({ ...shared, id: 'waiting', text: 'What time?' });
  box.put({ thread, headers, id: 'private', text: 'Where is the key?' });
  box.put({ ...shared, headers: [], id: 'unknown', text: 'Who has a copy?' });
  // Fifty more messages. A change of readers here must not end the search on this page.
  box.put({ thread, headers, id: 'aside', text: 'Is the door locked?' });
  for (let n = 0; n < 49; n += 1) box.put({ ...shared, id: 'more-' + n, text: 'Note ' + n });
  const ref = threadOf(id, thread, 'more-48');
  const e = await inTime(x, x.mailPort.threads.excerpt(ref, 100, undefined, true));
  assert.deepEqual(
    e.unanswered.map((w) => w.id),
    ['waiting', ...Array.from({ length: 49 }, (_, n) => 'more-' + n)],
  );
  assert.doesNotMatch(JSON.stringify(e), /Where is the key|Who has a copy|Is the door locked/);
});

both('mail.signature_block: as plain text where the service keeps one', async (x, p, id) => {
  const box = x.box(sam);
  const { targets } = x.mailPort;
  const block = () => inTime(x, targets.signature(accountOf(x, id)));
  assert.equal(await block(), null);
  box.signature = '<div>Sam Doe<br>Firm &amp; Sons</div><img src="https://firm.example/logo.png">';
  assert.equal(await block(), p === 'google' ? 'Sam Doe\nFirm & Sons' : null);
  assert.equal(x.web.asked.filter((a) => a.host === 'firm.example').length, 0);
});

both(
  'targets.build: a reply goes from the account that got the mail, under its own subject',
  async (x, _, id) => {
    x.box(sam).put({ id: 'm-1', thread: 't-1', subject: 'AW: Re: The offer' });
    const { targets } = x.mailPort;
    const to = [
      { kind: 'to' as const, handle: 'dana@FIRM.example' },
      { kind: 'to' as const, handle: DANA },
      { kind: 'cc' as const, handle: 'Kim@other.example' },
    ];
    const account = accountOf(x, id);
    const file = { name: 'a.pdf', sha256: 'f'.repeat(64), size: 3 };
    const reply = await inTime(
      x,
      targets.build(account, to, 'Another subject', threadOf(id, 't-1', 'm-1'), [file]),
    );
    assert.deepEqual(reply, {
      ...{ channel: 'mail', account: id, from: { address: sam.email } },
      ...{ to: [DANA], cc: ['kim@other.example'], bcc: [] },
      ...{ attachments: [file], subject: 'Re: The offer', replyTo: { threadId: 't-1', messageId: 'm-1' } },
    });
    const fresh = await inTime(x, targets.build(account, to.slice(0, 1), 'Lunch\r\nBcc: spy@evil.example'));
    assert.deepEqual(
      [fresh.channel === 'mail' && fresh.subject, 'replyTo' in fresh],
      ['Lunch Bcc: spy@evil.example', false],
    );
    await assert.rejects(targets.build({ ...account, id: x.mail }, to, '', threadOf(id, 't-1', 'm-1')));
    await assert.rejects(inTime(x, targets.build(account, [{ kind: 'to', handle: 'Dana' }], 'Hi')), {
      code: 'invalid_argument',
    });
    assert.deepEqual([targets.fits('Dana Reed'), targets.fits(DANA)], [false, true]);
  },
);

test('mail.from_on_card: two accounts of one service say each its own address', async (t) => {
  const x = await mailStart(t);
  x.box(samAtWork).name = 'Sam Doe';
  const from: unknown[] = [];
  for (const person of [sam, samAtWork]) {
    const account = accountOf(x, await x.link('google', person));
    const made = await inTime(
      x,
      x.mailPort.targets.build(account, [{ kind: 'to', handle: DANA }], 'The key'),
    );
    from.push(made.channel === 'mail' && made.from);
  }
  assert.deepEqual(from, [{ address: sam.email }, { address: samAtWork.email, name: 'Sam Doe' }]);
});

test('targets.subject: one "Re:", whatever the programs of other countries write', () => {
  for (const s of [
    'The offer',
    'Re: The offer',
    'RE: re: The offer',
    'AW: Re[2]: The offer',
    'Antw: SV: The offer',
  ])
    assert.equal(replySubject(s), 'Re: The offer', s);
  assert.equal(replySubject('Regarding: x'), 'Re: Regarding: x');
  assert.equal(replySubject(''), 'Re:');
});

both(
  'people.sent_mailbox: whom the owner writes to most, from the lines of sent mails alone',
  async (x, p, id) => {
    const box = x.box(sam);
    box.aliases = ['sam@old.example'];
    const now = x.clock.now();
    const sent = (to: string[], cc: string[] = [], more = {}) => box.sent({ to, cc, at: now - DAY, ...more });
    for (let n = 0; n < 5; n += 1) sent(['Dana Reed <dana@firm.example>'], ['kim@other.example', sam.email]);
    // The same person twice in one mail counts once, and with capitals it is the same person.
    sent(['Kim Lee <kim@other.example>'], ['KIM@OTHER.example', 'kim@OTHER.example']);
    sent(['Kim@other.example', GROUP, 'noreply@shop.example', 'x@reply.github.example']);
    sent(['old@other.example'], [], { at: now - 200 * DAY });
    sent(['auto@other.example'], [], { headers: [['Auto-Submitted', 'auto-replied']] });
    box.put({ from: 'often@other.example' });
    for (let n = 0; n < 40; n += 1) sent([`p${n}@many.example`], [], { at: now - 2 * DAY });
    await inTime(x, x.route('POST /accounts/{id}/pause', { params: { id } }));
    await x.resume(id);
    const from = x.mails.asked.length;
    const top = await inTime(x, x.mailPort.people.top(accountOf(x, id), now - 90 * DAY, 30));
    assert.equal(top.length, 30);
    assert.deepEqual(top.slice(0, 2), [
      { handle: 'kim@other.example', name: 'Kim Lee', count: 7 },
      { handle: 'dana@firm.example', name: 'Dana Reed', count: 5 },
    ]);
    const all = new Set(top.map((y) => y.handle));
    for (const not of [
      ...[GROUP, 'noreply@shop.example', 'x@reply.github.example', sam.email],
      ...['sam@old.example', 'old@other.example', 'often@other.example'],
      ...(p === 'google' ? ['auto@other.example'] : []),
    ])
      assert.ok(!all.has(not), not);
    // No text and no file of any mail was asked for.
    for (const a of x.mails.asked.slice(from)) {
      assert.ok(!/attachments/.test(a.path) && a.query.get('format') !== 'full', a.path);
      assert.doesNotMatch(a.query.get('$select') ?? '', /(?:^|,)body(?:,|$)/);
    }
    assert.deepEqual(
      x.read((r) => r.prepare("SELECT * FROM entities WHERE kind = 'person'").all([])),
      [],
    );
  },
);

both(
  'sampler.local_only: the owner’s own words, by whom they were written to, and nothing is kept',
  async (x, _, id) => {
    const box = x.box(sam);
    const now = x.clock.now();
    const block = '\n\nBest,\nSam Doe\nFirm & Sons';
    for (let n = 0; n < 6; n += 1)
      box.sent({
        ...{ id: `s-${n}`, thread: 't-1', at: now - n * DAY, subject: 'Re: The offer', to: [DANA] },
        text: `Point ${n}.${block}\n\nOn Mon, Dana wrote:\n> Their words`,
      });
    box.sent({ at: now - DAY, to: ['kim@other.example'], text: 'To Kim' });
    box.sent({ at: now - DAY, to: [DANA, 'kim@other.example'], text: 'To both' });
    box.sent({ at: now - DAY, to: ['ann@third.example'], text: 'To somebody unknown' });
    box.sent({ at: now - DAY, to: [DANA], text: 'Your login code is 482913. Bye' });
    x.tx((t) => {
      for (const [handle, audience] of [
        [DANA, 'investors'],
        ['kim@other.example', 'friends'],
      ])
        t.prepare(
          `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
         VALUES (?, 'work', 'person', ?, ?, ?, 1, 'owner', '{}', 0)`,
        ).run([x.newId('ent'), handle ?? '', JSON.stringify([handle]), audience ?? '']);
    });
    const before = x.written();
    const groups = await inTime(
      x,
      x.mailPort.samples(accountOf(x, id), { since: now - 365 * DAY, limit: 500 }),
    );
    assert.deepEqual(groups.map((g) => [g.space, g.channel, g.audience, g.items.length]).sort(), [
      ['work', 'mail', 'friends', 1],
      ['work', 'mail', 'investors', 7],
    ]);
    const texts = groups.flatMap((g) => g.items.map((i) => i.text));
    assert.ok(texts.includes('Point 0.') && texts.includes('To Kim'));
    for (const not of [/Firm & Sons/, /Their words/, /482913/, /To both/, /somebody unknown/])
      assert.doesNotMatch(JSON.stringify(groups), not);
    assert.ok(groups.flatMap((g) => g.items).some((i) => i.reply && i.conversation === 't-1'));
    // Nothing of it was written down: only the time of the last look may have changed.
    for (const word of ['Point 0', 'To Kim'])
      assert.ok(!before.includes(word) && !x.written().includes(word));
  },
);

test('mail.from_account: the account that the owner writes to them from, without a question', async (t) => {
  const x = await mailStart(t);
  const one = await x.link('google', sam);
  const two = await x.link('google', samAtWork);
  const three = await x.link('microsoft', alex);
  const all = [one, two, three].map((id) => accountOf(x, id));
  const now = x.clock.now();
  const choose = (...to: string[]) => inTime(x, x.mailPort.targets.choose(all, to));
  // Nobody has written to anybody: any of them will do, and none is asked about.
  assert.equal(await choose(DANA), one);
  for (let n = 0; n < 5; n += 1) x.box(alex).sent({ at: now - DAY, to: ['ann@third.example'] });
  x.box(samAtWork).sent({ at: now - DAY, to: ['ben@third.example'] });
  assert.equal(await choose(DANA), three, 'the one that is used most');
  x.box(samAtWork).put({ at: now - 30 * DAY, from: `Dana <${DANA}>` });
  x.box(sam).put({ at: now - 40 * DAY, from: `Dana <${DANA}>` });
  assert.equal(await choose(DANA), two, 'the one that got their newest mail');
  x.box(sam).sent({ at: now - 300 * DAY, to: [`Dana <${DANA}>`] });
  assert.equal(await choose(DANA), one, 'the one that the owner wrote to them from');
  x.box(alex).sent({ at: now - 20 * DAY, to: [DANA], cc: ['kim@other.example'] });
  assert.equal(await choose(DANA, 'kim@other.example'), three);
  // To all of them, and not to one of them.
  x.box(samAtWork).sent({ at: now - 2 * DAY, to: ['kim@other.example'] });
  assert.equal(await choose(DANA, 'kim@other.example'), three);
  assert.deepEqual(x.cards('question'), []);
  // One that does not answer now is not the one, and keeps nobody from writing.
  x.auth.google.end(sam);
  assert.equal(await choose(DANA), three);
});

both(
  'people.standing: what the owner said of a person who was joined to another holds for no mail and teaches no voice, until a split',
  async (x, p, id) => {
    const box = x.box(sam);
    const people = new StoredPeople({
      ...{ clock: x.clock, newId: x.newId, own: () => [sam.email], divided: () => undefined },
    });
    const all = [
      { handle: DANA, domain: 'firm.example', audience: 'investors' },
      { handle: 'kim@other.example', domain: 'other.example', audience: 'friends' },
    ];
    const ids = all.map(({ handle, audience }) =>
      x.tx((t) => {
        const made = people.ensure(t, { space: 'work' }, handleFrom(handle), handle, 'owner');
        t.prepare('UPDATE entities SET audience = ?, audience_confirmed = 1 WHERE id = ?').run([
          ...[audience, made?.entityId ?? ''],
        ]);
        return made?.entityId ?? assert.fail('this is the owner');
      }),
    );
    for (const { handle } of all) box.sent({ at: x.clock.now() - DAY, to: [handle], text: `To ${handle}` });
    const watches = all.map(
      ({ audience }) =>
        new MailWatch(x, id, [{ field: 'audience', op: 'equals', value: audience }], `on-${audience}`),
    );
    for (const w of watches) await w.look();
    /** Of a new mail from each of the two: how many each watch was told of. */
    const heard = async (): Promise<number[]> => {
      const came = all.map(({ handle, domain }) =>
        box.put({ at: x.clock.now(), from: handle, headers: proofLines(p, domain) }),
      );
      for (const w of watches) await w.look();
      return watches.map((w) => came.filter((m) => w.ids().includes(m.id)).length);
    };
    const taught = async (): Promise<string[]> => {
      const o = { since: x.clock.now() - 365 * DAY, limit: 500 };
      return (await inTime(x, x.mailPort.samples(accountOf(x, id), o))).map((g) => g.audience).sort();
    };
    assert.deepEqual(
      [await heard(), await taught()],
      [
        [1, 1],
        ['friends', 'investors'],
      ],
    );
    // They are one, the two answers do not agree, and nobody has said yet which holds.
    const [dana = '', kim = ''] = ids;
    x.tx((t) => people.merge(t, dana, kim, 'owner'));
    assert.deepEqual([await heard(), await taught()], [[0, 0], []]);
    // The owner's new answer is that of both addresses.
    x.tx((t) =>
      t
        .prepare("UPDATE entities SET audience = 'investors', audience_confirmed = 1 WHERE id = ?")
        .run([dana]),
    );
    assert.deepEqual([await heard(), await taught()], [[2, 0], ['investors']]);
    x.tx((t) => people.split(t, dana, [handleFrom('kim@other.example')]));
    assert.deepEqual(
      [await heard(), await taught()],
      [
        [1, 1],
        ['friends', 'investors'],
      ],
    );
  },
);
