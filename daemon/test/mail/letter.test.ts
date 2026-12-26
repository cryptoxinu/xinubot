import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodedWords, peopleIn } from '../../src/connectors/mail/headers.ts';
import { linesOf, unpacked } from '../../src/connectors/mail/imap/parts.ts';
import { type Letter, codedLine, messageIdOf, writtenOut } from '../../src/connectors/mail/letter.ts';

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

test('mail.frozen_bytes: files go along unchanged, each under its own name', () => {
  const data = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));
  const all = writtenOut(
    letter({
      files: [
        { name: 'Grüße "1"/x.pdf', mediaType: 'application/pdf', data },
        { name: '', mediaType: 'x\r\ny', data },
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
});

test('mail.letter: no name, subject or address can add a line or a reader', () => {
  const { head, body } = parted(
    letter({
      from: { address: 'sam@firm.example', name: 'Sam "the\\boss"\r\nBcc: spy@evil.example' },
      subject: 'Hi\r\nBcc: spy@evil.example\r\n\r\nother text',
    }),
  );
  assert.ok(!head.has('bcc'));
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
  for (const text of ['Grüße '.repeat(40), '=?utf-8?B?eA==?=', '👩‍🚀'.repeat(30), 'plain']) {
    const line = codedLine(text);
    assert.equal(decodedWords(line.replaceAll('\r\n', '')), text.trim());
    assert.ok(
      line.split('\r\n').every((x) => x.length <= 76),
      text,
    );
  }
});
