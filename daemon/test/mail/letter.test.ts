import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MailTarget } from '@xinu/proto';
import { decodedWords, peopleIn } from '../../src/connectors/mail/headers.ts';
import { linesOf, unpacked } from '../../src/connectors/mail/imap/parts.ts';
import {
  type Letter,
  bytesOut,
  codedLine,
  messageIdOf,
  onTheLine,
  writtenOut,
} from '../../src/connectors/mail/letter.ts';
import { arrived, asSent } from '../support/fake-mail/arrived.ts';

const TEXT = 'Grüße aus Köln.\n\nZwei Zeilen — und ein Ende ohne Umbruch';
const letter = (more: Partial<Letter> = {}): Letter => ({
  ...{ from: { address: 'sam@firm.example', name: 'Sam Doe' }, to: ['dana@firm.example'], cc: [], bcc: [] },
  ...{ subject: 'The key', key: 'act_01JZ0000000000000000000000', at: Date.UTC(2026, 11, 26, 9, 5, 7) },
  ...{ text: Buffer.from(TEXT), files: [], ...more },
});
const parted = (l: Letter): { head: Map<string, string>; body: string } => {
  const all = writtenOut(l).toString('latin1');
  const at = all.indexOf('\r\n\r\n');
  const lines = linesOf(Buffer.from(all.slice(0, at), 'latin1'));
  return { head: new Map(lines.map((x) => [x.name.toLowerCase(), x.value])), body: all.slice(at + 4) };
};

test('mail.frozen_bytes: the text arrives as the very bytes that were approved, and no line says who wrote the program', () => {
  const { head, body } = parted(letter());
  assert.equal(unpacked(Buffer.from(body, 'latin1'), 'base64').toString(), TEXT);
  assert.deepEqual(
    [...head.keys()],
    [
      ...['from', 'to', 'subject', 'date', 'message-id', 'mime-version', 'content-type'],
      'content-transfer-encoding',
    ],
  );
  assert.equal(head.get('date'), 'Sat, 26 Dec 2026 09:05:07 +0000');
  assert.equal(head.get('message-id'), '<act_01JZ0000000000000000000000@firm.example>');
  assert.doesNotMatch(writtenOut(letter()).toString('latin1'), /xinu|claude|bot|model|x-mailer|user-agent/i);
  assert.deepEqual(writtenOut(letter()), writtenOut(letter()));
  // A key with other signs has a short name, and always the same one.
  const odd = messageIdOf('mail:a/b c', 'sam@firm.example');
  assert.match(odd, /^[0-9a-f]{40}@firm\.example$/);
  assert.equal(odd, messageIdOf('mail:a/b c', 'sam@firm.example'));
});

test('mail.large_files: a file of many megabytes goes along, and one sign that may not stand there is still found', () => {
  const data = Buffer.alloc(20 * 1024 * 1024, 'a');
  const raw = writtenOut(letter({ files: [{ name: 'film.bin', mediaType: 'video/mp4', data }] }));
  assert.ok(raw.length > 26 * 1024 * 1024);
  const text = raw.toString('latin1');
  assert.equal(onTheLine(text).length, raw.length);
  for (const odd of ['\u010d', '\r', '\n', '\0', '\x7f', '\n\r'])
    assert.throws(() => onTheLine(`${text}${odd}a`), /not all of this is plain letters/, JSON.stringify(odd));
});

test('mail.size: how large a mail will be is known before a file is read, and never said to be less', () => {
  const to = Array.from({ length: 40 }, (_, i) => `reader-${i}@firm.example`);
  const texts = ['', TEXT, '契約書'.repeat(5000)];
  const names = ['a.txt', `${'契約書'.repeat(83)}.pdf`, `${'plan '.repeat(50)}.pdf`];
  const references = Array.from({ length: 90 }, (_, i) => `${'r'.repeat(60)}${i}@x.example`);
  for (const text of texts)
    for (const sizes of [[], [0], [1], [57], [58, 1000], [300_000, 7, 100_001]]) {
      const files = sizes.map((size, i) => ({
        ...{ name: names[i] ?? '', mediaType: 'application/pdf', data: Buffer.alloc(size, 'a') },
      }));
      const more = {
        to,
        bcc: ['ann@firm.example'],
        subject: '契約書'.repeat(300),
        text: Buffer.from(text),
        files,
      };
      const from = { address: 'sam@firm.example', name: 'Sam Döe '.repeat(20).trim() };
      const answers = { id: 'last@x.example', references };
      const size = writtenOut(letter({ ...more, from, answers }), { isMarked: true }).length;
      const target = {
        ...{ channel: 'mail', account: 'acc_1', to, cc: [], bcc: more.bcc, subject: more.subject },
        attachments: files.map((f) => ({ name: f.name, sha256: '', size: f.data.length })),
      } as unknown as MailTarget;
      const most = bytesOut(target, Buffer.from(text));
      assert.ok(most >= size, `${most} is less than ${size}`);
      assert.ok(most - size < 16 * 1024 * (1 + files.length), `${most} is far more than ${size}`);
    }
});

test('mail.frozen_bytes: files go along unchanged, each under its own name', () => {
  const data = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));
  const all = writtenOut(
    letter({
      files: [
        { name: 'Grüße "1"_x.pdf', mediaType: 'application/pdf', data },
        { name: 'file', mediaType: 'x\r\ny', data },
      ],
    }),
  ).toString('latin1');
  const [, border = ''] = /boundary="([^"]+)"/.exec(all) ?? [];
  const [, text = '', first = '', second = '', end] = all.split(`--${border}`);
  assert.equal(end, '--\r\n');
  const bytes = (part: string): Buffer =>
    unpacked(Buffer.from(part.split('\r\n\r\n')[1] ?? '', 'latin1'), 'base64');
  assert.equal(bytes(text).toString(), TEXT);
  assert.deepEqual([bytes(first), bytes(second)], [data, data]);
  assert.match(first, /filename="Gr__e _1__x\.pdf";\r\n filename\*=utf-8''Gr%C3%BC%C3%9Fe%20%221%22_x\.pdf/);
  assert.match(second, /application\/octet-stream[\s\S]*filename="file"/);
});

test('mail.letter: a long name of a file and a long subject go whole, in lines that every server takes', () => {
  for (const name of [
    `${'Vertrag '.repeat(28)}.pdf`,
    `${'契約'.repeat(125)}.pdf`,
    `${'👩‍🚀'.repeat(80)}.pdf`,
  ]) {
    const subject = `Re: ${name.repeat(5)}`;
    const data = Buffer.from('x');
    const raw = writtenOut(letter({ subject, files: [{ name, mediaType: 'application/pdf', data }] }));
    const mail = arrived(raw.toString('latin1'));
    assert.equal(mail.files[0]?.name, name);
    assert.equal(asSent(mail).subject, subject);
    for (const line of mail.raw.split('\r\n'))
      assert.ok(line.length <= 998, `${line.length} signs in one line`);
  }
});

test('mail.reply_headers: an answer names the mail that it answers, and the thread before it', () => {
  const { head } = parted(
    letter({ answers: { id: 'm2@x.example', references: ['m1@x.example', 'm2@x.example'] } }),
  );
  assert.deepEqual(
    [head.get('in-reply-to'), head.get('references')],
    ['<m2@x.example>', '<m1@x.example> <m2@x.example>'],
  );
  const references = Array.from({ length: 90 }, (_, i) => `r${i}@x.example`);
  const ids = (
    parted(letter({ answers: { id: 'last@x.example', references } })).head.get('references') ?? ''
  ).split(' ');
  assert.deepEqual([ids.length, ids[0], ids.at(-1)], [20, '<r0@x.example>', '<last@x.example>']);
  // An id that a stranger made up cannot begin a line of its own.
  const evil = parted(letter({ answers: { id: 'a@x>\r\nBcc: spy@evil.example', references: [] } }));
  assert.deepEqual([evil.head.has('in-reply-to'), evil.head.has('bcc')], [false, false]);
  // And should a letter of two bytes ever get as far as the finished mail, nothing is made of it.
  for (const text of ['\u010d', 'ü', 'a\rb', 'a\nb', '\0']) assert.throws(() => onTheLine(text), text);
  assert.equal(onTheLine('a: b\r\n').toString(), 'a: b\r\n');
});

test('mail.letter: no name, subject or address can add a line or a reader', () => {
  const evil = 'Hi\r\nBcc: spy@evil.example\r\n\r\nother text';
  const data = Buffer.from('x');
  // What was approved is not cleaned here, where nobody sees it any more: it does not go at all.
  for (const [what, more] of Object.entries<Partial<Letter>>({
    'a subject with a line of its own': { subject: evil },
    'a subject with a sign that nobody sees': { subject: 'The\u200b key' },
    'a sender with a line of their own': { from: { address: 'sam@firm.example', name: evil } },
    'a file with a line of its own': { files: [{ name: evil, mediaType: 'text/plain', data }] },
    'a file in another folder': { files: [{ name: '../a.txt', mediaType: 'text/plain', data }] },
    'a file without a name': { files: [{ name: '', mediaType: 'text/plain', data }] },
    'a file whose name is too long': { files: [{ name: 'a'.repeat(256), mediaType: 'text/plain', data }] },
  }))
    assert.throws(() => writtenOut(letter(more)), { code: 'invalid_argument' }, what);
  const { head, body } = parted(
    letter({ from: { address: 'sam@firm.example', name: 'Sam "the\\boss", spy@evil.example' } }),
  );
  assert.deepEqual(
    peopleIn(head.get('from') ?? '').map((p) => p.handle.value),
    ['sam@firm.example'],
  );
  assert.equal(unpacked(Buffer.from(body, 'latin1'), 'base64').toString(), TEXT);
  for (const to of [
    'a@x.example\r\nRCPT TO:<b@y.example>',
    'a b@x.example',
    '<a@x.example>',
    'a@x.example,b@y.example',
    'ü@x.example',
  ])
    assert.throws(() => writtenOut(letter({ to: [to] })), { code: 'invalid_argument' }, to);
  assert.throws(() => writtenOut(letter({ to: [] })), { code: 'invalid_argument' });
  const texts = [
    'Grüße '.repeat(40).trim(),
    '=?utf-8?B?eA==?=',
    '👩‍🚀'.repeat(30),
    'plain',
    'word '.repeat(99).trim(),
  ];
  for (const text of texts) {
    const line = codedLine(text);
    assert.equal(decodedWords(line.replaceAll('\r\n', '')), text);
    assert.ok(
      line.split('\r\n').every((x) => x.length <= 76),
      text,
    );
  }
});
