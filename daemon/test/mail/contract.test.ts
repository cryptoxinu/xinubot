import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { linkOf, senderOf } from '../../src/connectors/mail/waiting.ts';
import type { MailProvider } from '../support/fake-mail/index.ts';
import type { MailBox } from '../support/fake-mail/box.ts';
import { cloudTest } from '../support/mail-cloud.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { type MailTest, factsOf, mailStart, mailsOf, textOf } from '../support/mail-start.ts';
import { inTime } from '../support/mcp-start.ts';

const DAY = 24 * 60 * 60_000;
const PROVIDERS = ['google', 'microsoft'] as const;
/** The same case on each back end (06, section 4.9). */
const both = (name: string, fn: (x: MailTest, p: MailProvider, id: string) => Promise<void>): void => {
  for (const p of PROVIDERS)
    test(`${name}: ${p}`, async (t: TestContext) => {
      const x = await mailStart(t);
      await fn(x, p, await x.link(p, sam));
      assert.deepEqual(x.mails.writes(), [], 'something was changed there');
    });
};
const subjects = (all: readonly JsonObject[]): unknown[] => all.map((m) => m['subject']);

async function inlinePictures(x: MailTest, id: string, box: MailBox, mime: boolean): Promise<void> {
  const picture = { type: 'image/png', data: Buffer.from('picture') };
  box.put({
    subject: 'Letterhead',
    at: x.clock.now(),
    html: '<p>See you there.</p><img src="cid:brand">',
    files: [
      { ...picture, name: 'logo.png', inline: true },
      { ...picture, name: 'plan.png' },
      { name: 'plan.pdf', type: 'application/pdf', data: Buffer.from('%PDF'), inline: true },
      ...(mime ? [{ ...picture, name: 'badge.png', contentId: 'brand' }] : []),
    ],
  });
  const c = x.mailPort.connector;
  const a = x.account(id);
  const w = await inTime(
    x,
    c.at(a, async (b, y) => {
      const [head] = await b.search(y, { subject: 'Letterhead' }, 1);
      assert.ok(head);
      return b.message(y, head.id);
    }),
  );
  assert.deepEqual(
    w.attachments.filter((f) => f.isInline).map((f) => f.name),
    mime ? ['logo.png', 'badge.png'] : ['logo.png'],
  );
  const shown = c.message(a, w).attachments;
  assert.equal(shown.length, w.attachments.length);
  assert.equal(
    shown.some((f) => 'isInline' in f),
    false,
  );
}

both('mail.contract, inline pictures', (x, p, id) => inlinePictures(x, id, x.box(sam), p === 'google'));
cloudTest('imap.contract, inline pictures', ({ x, box }, id) => inlinePictures(x, id, box, true));

both('mail.contract, search by each field', async (x, _, id) => {
  const box = x.box(sam);
  const day = Date.UTC(2026, 11, 10);
  const at = (n: number): number => day + n * DAY;
  box.put({ subject: 'Lunch', text: 'Shall we eat at the harbour?', at: at(0), labels: ['Friends'] });
  box.put({ subject: 'The offer', from: 'Kim Lee <kim@other.example>', text: 'Ten percent.', at: at(1) });
  box.put({
    ...{ subject: 'The contract', at: at(2), cc: ['Ann <ann@firm.example>'] },
    files: [{ name: 'contract.pdf', type: 'application/pdf', data: Buffer.from('%PDF') }],
  });
  box.sent({ subject: 'Re: The offer', to: ['Kim Lee <kim@other.example>'], text: 'Twelve.', at: at(3) });
  box.put({ subject: 'The offer that is not finished', folder: 'drafts', at: at(4) });
  box.put({ subject: 'You have won an offer', folder: 'spam', at: at(4) });
  box.put({ subject: 'An offer of old', folder: 'bin', at: at(4) });
  const w = await x.atWork();
  const find = async (query: JsonObject): Promise<unknown[]> =>
    subjects(mailsOf(await x.tool(w, 'search', { account: id, query })));
  // Newest first, with what was sent, and without drafts, the bin and what counts as spam.
  assert.deepEqual(await find({ text: 'offer' }), ['Re: The offer', 'The offer']);
  assert.deepEqual(await find({ text: 'the harbour' }), ['Lunch']);
  assert.deepEqual(await find({ text: '"at the harbour"' }), ['Lunch']);
  assert.deepEqual(await find({ from: 'kim@other.example' }), ['The offer']);
  assert.deepEqual(await find({ to: 'kim@other.example' }), ['Re: The offer']);
  assert.deepEqual(await find({ to: 'ann@firm.example' }), ['The contract']);
  assert.deepEqual(await find({ subject: 'contract' }), ['The contract']);
  assert.deepEqual(await find({ after: '2026-12-12' }), ['Re: The offer', 'The contract']);
  assert.deepEqual(await find({ before: '2026-12-11' }), ['Lunch']);
  assert.deepEqual(await find({ hasAttachment: true }), ['The contract']);
  assert.deepEqual(await find({ label: 'Friends' }), ['Lunch']);
  assert.deepEqual(await find({ text: 'nothing of the kind' }), []);
  const [first] = mailsOf(await x.tool(w, 'search', { query: { subject: 'contract' } }));
  assert.deepEqual(
    [first?.['from'], first?.['to'], first?.['hasAttachment'], first?.['sent'], first?.['date']],
    ['Dana Reed <dana@firm.example>', [sam.email], true, false, '2026-12-12T00:00:00.000Z'],
  );
});

both('mail.contract, no word of a question is a command there', async (x, _, id) => {
  const box = x.box(sam);
  box.put({ subject: 'Hers', from: 'Dana <dana@firm.example>' });
  box.put({ subject: 'His', from: 'Kim <kim@other.example>' });
  const w = await x.atWork();
  for (const from of [
    'dana@firm.example" OR from:"kim@other.example',
    'dana@firm.example OR from:kim@other.example',
    'dana@firm.example) OR (kim@other.example',
    'dana@firm.example\\" OR "',
  ]) {
    const found = await x.tool(w, 'search', { account: id, query: { from } });
    assert.ok(!subjects(mailsOf(found)).includes('His'), from);
  }
  // A question of signs alone finds nothing or everything, and breaks nothing.
  assert.notEqual((await x.tool(w, 'search', { query: { text: '"" ( ) \\ :' } })).isError, true);
});

both('mail.contract, pages that are short, empty, or meet a mail that is gone', async (x, p) => {
  const box = x.box(sam);
  const ids = Array.from({ length: 23 }, (_, n) => box.put({ subject: `News ${n}` }).id);
  [box.page, box.emptyFirst] = [7, true];
  const w = await x.atWork();
  const all = mailsOf(await x.tool(w, 'search', { query: { subject: 'news' }, limit: 50 }));
  assert.deepEqual(
    subjects(all),
    Array.from({ length: 23 }, (_, n) => `News ${22 - n}`),
  );
  assert.equal(mailsOf(await x.tool(w, 'search', { query: { subject: 'news' }, limit: 9 })).length, 9);
  if (p !== 'google') return;
  // Deleted between the list and the look at each.
  let isGone = false;
  x.mails.before = (one) => {
    if (/^\/messages\/./.test(one.path) && !isGone) {
      isGone = true;
      box.remove(ids[3] ?? '');
    }
    return Promise.resolve();
  };
  const rest = mailsOf(await x.tool(w, 'search', { query: { subject: 'news' }, limit: 50 }));
  assert.equal(rest.length, 22);
});

both('mail.contract, where the mailbox itself shows a mail', async (x, p, id) => {
  const mail = x.box(sam).put({ id: 'm-1', thread: 't-1', subject: 'The offer' });
  const a = x.account(id);
  const w = await x.mailPort.connector.whole(a, { account: id, threadId: 't-1', messageId: mail.id });
  const link = linkOf(a, w);
  if (p === 'google')
    assert.equal(
      link,
      `https://mail.google.com/mail/?authuser=${encodeURIComponent(sam.email)}#all/${w.threadId}`,
    );
  // Microsoft says it itself, and no address but a safe one is taken from there.
  else assert.match(link, /^https:\/\/outlook\.example\/owa\/\?ItemID=m-1&/);
  for (const strange of ['http://outlook.example/1', 'ftp://outlook.example/1', ''])
    assert.equal(linkOf({ config: { backend: 'graph' } }, { threadId: 't', link: strange }), '');
  assert.equal(linkOf({ config: { backend: 'imap', address: sam.email } }, { threadId: 't' }), '');
});

test('waiting.sender: a name of any length leaves the address in sight', () => {
  const from = { handle: { kind: 'email', value: 'dana@firm.example' }, name: 'Dana' } as const;
  assert.equal(senderOf('Dana <dana@firm.example>', { from }), 'Dana <dana@firm.example>');
  const long = `${'Your bank, really '.repeat(20)}<dana@firm.example>`;
  assert.equal(senderOf(long, { from }), 'dana@firm.example');
  assert.ok(senderOf('x'.repeat(5000), { from: null }).length < 300);
});

both('mail.contract, a mail and its thread', async (x, _, id) => {
  const box = x.box(sam);
  const first = box.put({ id: 'm-1', thread: 't-1', subject: 'The offer', text: 'Ten percent.\nDana' });
  box.sent({ id: 'm-2', thread: 't-1', subject: 'Re: The offer', text: 'Twelve?' });
  box.put({ id: 'm-3', thread: 't-1', subject: 'Re: The offer', html: '<p>Eleven.</p><p>Dana</p>' });
  box.put({ id: 'm-4', thread: 't-1', subject: 'Re: The offer', folder: 'drafts' });
  box.put({ id: 'm-5', thread: 't-1', subject: 'Re: The offer', folder: 'bin' });
  const w = await x.atWork();
  const ref = { channel: 'mail', account: id, threadId: 't-1', messageId: first.id };
  const one = await x.tool(w, 'read', { ref });
  const mail = factsOf(one)['mail'] as JsonObject;
  assert.deepEqual([mail['ref'], mail['subject'], mail['sent']], [ref, 'The offer', false]);
  assert.match(textOf(one), /\nTen percent\.\nDana\n/);
  const thread = await x.tool(w, 'thread', { ref });
  assert.deepEqual(
    mailsOf(thread).map((m) => [(m['ref'] as JsonObject)['messageId'], m['sent']]),
    [
      ['m-1', false],
      ['m-2', true],
      ['m-3', false],
    ],
  );
  assert.match(textOf(thread), /Ten percent[\s\S]*Twelve\?[\s\S]*Eleven\.\n\nDana/);
  const newest = await x.tool(w, 'thread', { ref, limit: 1 });
  assert.deepEqual(
    mailsOf(newest).map((m) => (m['ref'] as JsonObject)['messageId']),
    ['m-3'],
  );
});

both('mail.contract, the id of a thread is an id and no part of a question', async (x, _, id) => {
  const box = x.box(sam);
  box.put({ id: 'm-1', thread: 't-1', text: 'Ten percent.' });
  box.put({ id: 'm-2', thread: 't-2', text: 'Of somebody else.' });
  for (const threadId of ["t-1' or conversationId eq 't-2", "t-1''", "' or true or '", 't-1 or 1 eq 1']) {
    const n = x.mails.asked.length;
    const said = await x.alone('thread', { ref: { account: id, threadId, messageId: 'm-1' } });
    assert.ok(said.isError === true, threadId);
    assert.doesNotMatch(textOf(said), /Ten percent|somebody else/);
    // None of it was put to the service as a filter.
    assert.ok(!x.mails.asked.slice(n).some((a) => /t-1|true/.test(a.query.get('$filter') ?? '')), threadId);
  }
});

both('mail.contract, encodings of old, names and people', async (x, p, id) => {
  const box = x.box(sam);
  const latin = Buffer.from('Gr\xfc\xdfe aus K\xf6ln', 'latin1');
  box.put({ id: 'm-1', bytes: { data: latin, charset: 'iso-8859-1' } });
  const greek = Buffer.from([0xca, 0xe1, 0xeb, 0xe7, 0xec, 0xdd, 0xf1, 0xe1]);
  box.put({ id: 'm-2', bytes: { data: greek, charset: 'windows-1253' } });
  const japanese = Buffer.from('\x1b$B$3$s$K$A$O\x1b(B', 'latin1');
  box.put({ id: 'm-3', bytes: { data: japanese, charset: 'iso-2022-jp' } });
  const w = await x.atWork();
  const read = (n: number) =>
    x.tool(w, 'read', { ref: { account: id, threadId: `m-${n}`, messageId: `m-${n}` } });
  assert.match(textOf(await read(1)), /Grüße aus Köln/);
  assert.match(textOf(await read(2)), /Καλημέρα/);
  assert.match(textOf(await read(3)), /こんにちは/);
  if (p !== 'google') return;
  // Google gives the lines as they stand in the mail, and Microsoft has read them already.
  box.put({
    ...{ id: 'm-4', subject: '=?utf-8?B?R3LDvMOf?= =?utf-8?Q?e_aus_K=C3=B6ln?=' },
    ...{ from: '=?iso-8859-1?Q?J=F6rg?= <joerg@firm.example>' },
    to: [`"Boss, The <boss@work.example>" <${sam.email}>`],
    // Nobody knows this encoding, and the text is one of the usual ones all the same.
    bytes: { data: Buffer.from('Schöne Grüße'), charset: 'x-unknown' },
  });
  const four = await read(4);
  const mail = factsOf(four)['mail'] as JsonObject;
  assert.deepEqual([mail['subject'], mail['from']], ['Grüße aus Köln', 'Jörg <joerg@firm.example>']);
  assert.deepEqual(mail['to'], [`Boss, The <boss@work.example> <${sam.email}>`]);
  assert.match(textOf(four), /Schöne Grüße/);
});

both('mail.contract, a busy service is asked again, and three times at most', async (x, p, id) => {
  const mail = x.box(sam).put({ id: 'm-1' });
  const read = () => x.alone('read', { ref: { account: id, threadId: mail.thread, messageId: 'm-1' } });
  const [when, busy] = [
    /^\/messages\/m-1$/,
    { status: 429, type: 'application/json', headers: { 'retry-after': '2' }, body: '{}' },
  ];
  x.mails.refuse(busy, { times: 1, when });
  x.mails.refuse({ status: 503, body: 'try again later' }, { times: 2, when });
  assert.match(textOf(await read()), /Words of a mail/);
  const before = x.mails.asked.length;
  x.mails.refuse({ status: 500, body: 'broken' }, { times: 4, when });
  const broken = await read();
  assert.deepEqual([broken.isError, broken.code], [true, 'provider_error']);
  assert.equal(x.mails.asked.slice(before).filter((a) => when.test(a.path)).length, 4);
  // What is wrong with the service is no fault of the sign-in.
  assert.equal((await x.view(x.account(id).connection?.suite ?? '')).words, 'working');
  // One that wants to be left alone for an hour is left alone.
  const late = { ...busy, headers: { 'retry-after': '3600' } };
  x.mails.refuse(late, { when });
  const at = x.clock.elapsed();
  assert.equal((await read()).code, 'provider_error');
  assert.ok(x.clock.elapsed() - at < 60_000);
  // Google says the same with another number.
  if (p === 'google') {
    const body = JSON.stringify({ error: { code: 403, errors: [{ reason: 'rateLimitExceeded' }] } });
    x.mails.refuse({ status: 403, type: 'application/json', body }, { when });
    assert.match(textOf(await read()), /Words of a mail/);
  }
});

both('mail.contract, an answer that nobody can read, or that leads away', async (x, p, id) => {
  x.box(sam).put({ id: 'm-1' });
  const when = /^\/messages/;
  const search = () => x.alone('search', { account: id, query: { text: 'words' } });
  for (const body of ['', '[]', '<html>', 'null', '{"a":'])
    for (const type of ['application/json', 'text/html']) {
      x.mails.refuse({ type, body }, { when });
      assert.equal((await search()).code, 'provider_error', body);
    }
  if (p !== 'microsoft') return;
  const away = { value: [], '@odata.nextLink': 'https://example.com/next?page=2' };
  x.mails.refuse({ type: 'application/json', body: JSON.stringify(away) }, { when });
  assert.equal((await search()).code, 'provider_error');
  assert.equal(x.web.hits('example.com/next'), 0, 'the token went to another place');
});

both('mail.contract, files are listed, and saved without a look into them', async (x, p, id) => {
  const box = x.box(sam);
  const pdf = Buffer.from('%PDF-1.7 the-words-of-the-file');
  box.put({
    ...{ id: 'm-1', html: '<p>See the file.</p><img src="cid:one">' },
    files: [
      { name: 'offer.pdf', type: 'application/pdf', data: pdf },
      { name: 'logo.png', type: 'image/png', data: Buffer.from('the-words-of-the-picture'), inline: true },
      { name: 'large.zip', type: 'application/zip', data: Buffer.alloc(21 * 1024 * 1024) },
      ...(p === 'microsoft' ? [{ name: 'in the cloud', type: '', data: Buffer.alloc(0), link: true }] : []),
    ],
  });
  const w = await x.atWork();
  const ref = { account: id, threadId: 'm-1', messageId: 'm-1' };
  const read = await x.tool(w, 'read', { ref });
  const files = (factsOf(read)['mail'] as JsonObject)['attachments'] as JsonObject[];
  assert.deepEqual(
    files.slice(0, 3).map((f) => [f['name'], f['mediaType'], f['size'], f['content']]),
    [
      ['offer.pdf', 'application/pdf', pdf.length, 'not read'],
      ['logo.png', 'image/png', 24, 'not read'],
      ['large.zip', 'application/zip', 21 * 1024 * 1024, 'not read'],
    ],
  );
  assert.ok(!x.mails.asked.some((a) => /attachments\/./.test(a.path)), 'a file was fetched for a look at it');
  const ids = files.map((f) => f['id'] as string);
  const saved = await x.tool(w, 'read', { ref, saveAttachments: [...ids, 'no-such-file'] });
  const list = factsOf(saved)['saved'] as JsonObject[];
  assert.deepEqual(
    list.slice(0, 3).map((f) => [f['name'], f['saved']]),
    [
      ['offer.pdf', true],
      ['logo.png', true],
      ['large.zip', false],
    ],
  );
  assert.deepEqual(
    list.slice(3).map((f) => f['saved']),
    ids
      .slice(3)
      .map(() => false)
      .concat(false),
  );
  const digest = list[0]?.['blob'] as string;
  const [row] = x.read((r) => r.prepare('SELECT * FROM blobs WHERE sha256 = ?').all([digest]));
  assert.match(JSON.stringify(row), /untrusted/);
  assert.match(JSON.stringify(row), new RegExp(`${id}/m-1`));
  assert.doesNotMatch(textOf(read) + textOf(saved), /the-words-of/);
});

both(
  'mail.contract, names of files and subjects are read once, and an ending is always seen',
  async (x, p, id) => {
    const box = x.box(sam);
    const [typed, coded] = [
      '=?UTF-8?B?SGk=?=',
      (s: string) => `=?utf-8?B?${Buffer.from(s).toString('base64')}?=`,
    ];
    const [type, data] = ['text/plain', Buffer.from('x')];
    const files = [
      // Somebody has typed what looks like a coded word, and their program has coded that.
      { name: typed, line: coded(typed), type, data },
      { name: `invoice.pdf${' '.repeat(180)}.exe`, type, data },
      { name: `${'plan '.repeat(100)}.pdf.exe`, type, data },
      // Google hands on what it does not read, and Microsoft reads all.
      ...(p === 'google' ? [{ name: coded('Grüße.pdf'), type, data }] : []),
    ];
    box.put({
      id: 'm-1',
      subject: p === 'google' ? coded(typed) : typed,
      from: `${typed} <dana@firm.example>`,
      files,
    });
    const w = await x.atWork();
    const read = await x.tool(w, 'read', { ref: { account: id, threadId: 'm-1', messageId: 'm-1' } });
    const mail = factsOf(read)['mail'] as JsonObject;
    assert.equal(mail['subject'], typed);
    const [first, second, third = '', fourth] = (mail['attachments'] as { name: string }[]).map(
      (f) => f.name,
    );
    assert.deepEqual([first, second], [typed, 'invoice.pdf .exe']);
    assert.ok(third.length <= 255 && third.endsWith('.exe'), third);
    assert.equal(fourth, p === 'google' ? 'Grüße.pdf' : undefined);
  },
);

both('mail.contract, the signature, the newest and whom the owner wrote to', async (x, p, id) => {
  const box = x.box(sam);
  box.signature = '<div>Sam Doe<br>Firm &amp; Sons<br><a href="https://firm.example/">firm.example</a></div>';
  box.put({ subject: 'Old', at: Date.UTC(2026, 10, 1) });
  const now = x.clock.now();
  box.sent({ subject: 'To Dana', at: now - DAY });
  const c = x.mailPort.connector;
  const a = x.account(id);
  const got = await inTime(
    x,
    c.at(a, async (b, y) => ({
      newest: (await b.newestInInbox(y))?.subject,
      signature: await b.signature(y, sam.email),
      count: await b.sentCount(y, now - 30 * DAY, 10),
      to: (await b.sentTo(y, 'dana@firm.example', now - 30 * DAY, 5)).map((h) => h.subject),
      from: (await b.newestFrom(y, 'dana@firm.example', now - 365 * DAY))?.subject,
      nobody: await b.newestFrom(y, 'nobody@firm.example', now - 365 * DAY),
    })),
  );
  assert.deepEqual(got, {
    ...{ newest: 'Old', signature: p === 'google' ? box.signature : null, count: 1 },
    ...{ to: ['To Dana'], from: 'Old', nobody: null },
  });
});

test('mail.contract, the limits of a mailbox are kept: many mails and long threads at once', async (t) => {
  for (const p of PROVIDERS)
    await t.test(p, async (t) => {
      const x = await mailStart(t);
      const id = await x.link(p, sam);
      const box = x.box(sam);
      for (let n = 0; n < 40; n += 1) box.put({ id: `m-${n}`, thread: 't-1', subject: `News ${n}` });
      const w = await x.atWork();
      const before = x.mails.asked.length;
      await x.tool(w, 'search', { query: { subject: 'news' }, limit: 50 });
      await x.tool(w, 'thread', { ref: { account: id, threadId: 't-1', messageId: 'm-1' }, limit: 50 });
      const met = x.mails.asked.slice(before);
      assert.deepEqual(
        met.filter((a) => a.status === 429).map((a) => a.path),
        [],
      );
    });
});
