import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subjectOf } from '../../src/connectors/mail/headers.ts';
import { linesOf, paramOf, partsOf, sizeOf, unpacked } from '../../src/connectors/mail/imap/parts.ts';
import { rangesOf } from '../../src/connectors/mail/imap/session.ts';
import {
  type Answer,
  Reader,
  type Value,
  nameOfBox,
  piecesOf,
  valuesIn,
} from '../../src/connectors/mail/imap/wire.ts';
import { writtenOut } from '../../src/connectors/mail/letter.ts';

/** An answer that comes in pieces of so many bytes. */
const read = (all: string, size = all.length, most = 10_000): Promise<Answer> => {
  const bytes = Buffer.from(all, 'latin1');
  let at = 0;
  const next = (): Promise<Buffer | null> => {
    const piece = bytes.subarray(at, (at += size));
    return Promise.resolve(piece.length === 0 ? null : piece);
  };
  return new Reader(next, most).answer();
};
const values = async (all: string): Promise<Value[]> => valuesIn(await read(`${all}\r\n`));
const b = (s: string): Buffer => Buffer.from(s, 'latin1');

test('imap.wire: an answer is the same however it is cut, and a text never becomes a mark', async () => {
  const all =
    '* 3 FETCH (UID 7 FLAGS (\\Seen) BODY[1]<0> {11}\r\n) OK {3}\r\nx BODY[HEADER.FIELDS (FROM TO)] NIL)\r\n';
  for (const size of [1, 2, 7, 1000])
    assert.deepEqual(
      valuesIn(await read(all, size)),
      [
        '*',
        '3',
        'FETCH',
        [
          'UID',
          '7',
          'FLAGS',
          ['\\Seen'],
          'BODY[1]<0>',
          b(') OK {3}\r\nx'),
          'BODY[HEADER.FIELDS (FROM TO)]',
          null,
        ],
      ],
      `in pieces of ${size}`,
    );
  assert.deepEqual(await values('* LIST () "/" "a \\"b\\" \\\\ {5}"'), [
    '*',
    'LIST',
    [],
    b('/'),
    b('a "b" \\ {5}'),
  ]);
  // The word NIL in a text is a text.
  assert.deepEqual(await values('("NIL" nil)'), [[b('NIL'), null]]);
});

test('imap.wire: an answer that nobody can read ends, and is no reading without end', async () => {
  for (const bad of ['(', '(a (b)', ')', 'a)', '"without an end', `${'('.repeat(200)}${')'.repeat(200)}`])
    await assert.rejects(values(bad), /nobody can read/, bad);
  await assert.rejects(read('* X {99999999999}\r\n'), /too large/);
  await assert.rejects(read('* X {500}\r\nabc'), /broke off/);
  await assert.rejects(read('no end of the line'), /broke off/);
  await assert.rejects(read('x'.repeat(3_000_000), 100_000, 1e9), /nobody can read/);
});

test('imap.wire: no text of a stranger is a command', () => {
  const said = (...args: Parameters<typeof piecesOf>[2]): string[] =>
    piecesOf('x1', 'UID SEARCH', args).map((p) => p.toString('utf8'));
  assert.deepEqual(said('FROM', { text: 'dana@firm.example' }), [
    'x1 UID SEARCH FROM "dana@firm.example"\r\n',
  ]);
  assert.deepEqual(said('TEXT', { text: 'a "b" \\' }), ['x1 UID SEARCH TEXT "a \\"b\\" \\\\"\r\n']);
  // A line break goes as bytes whose number is said before them, and the server takes them for nothing else.
  const evil = 'a"\r\nx2 STORE 1 +FLAGS \\Deleted';
  assert.deepEqual(said('TEXT', { text: evil }), [`x1 UID SEARCH TEXT {${evil.length}}\r\n`, `${evil}\r\n`]);
  assert.deepEqual(said('TEXT', { text: 'Köln' }, 'SINCE', '1-Dec-2026'), [
    'x1 UID SEARCH TEXT {5}\r\n',
    'Köln SINCE 1-Dec-2026\r\n',
  ]);
  assert.throws(() => said({ text: 'a\0b' }));
  assert.throws(() => said('ALL\r\nx2 LOGOUT'));
  assert.equal(rangesOf([9, 4, 5, 6, 1, 9]), '1,4:6,9');
});

test('imap.parts: what a mail is made of, whose name may be written in each of three ways', async () => {
  assert.equal(nameOfBox('Entw&APw-rfe &- mehr'), 'Entwürfe & mehr');
  const of = async (s: string) => partsOf((await values(s))[0]);
  assert.deepEqual(await of('("TEXT" "plain" ("charset" "utf-8") NIL NIL "7bit" 12 1 NIL NIL NIL NIL)'), [
    {
      ...{ section: '1', type: 'text/plain', name: '', charset: 'utf-8', encoding: '7bit', octets: 12 },
      ...{ isAttached: false, disposition: '', contentId: '' },
    },
  ]);
  const [picture] = await of('("IMAGE" "png" NIL "<logo>" NIL "base64" 78 NIL ("INLINE" NIL) NIL NIL)');
  assert.deepEqual(
    [picture?.disposition, picture?.contentId, picture?.isAttached],
    ['inline', '<logo>', false],
  );
  const text = (type: string): string =>
    `("text" "${type}" NIL NIL NIL "quoted-printable" 9 1 NIL NIL NIL NIL)`;
  const file = `("application" "pdf" ("name" "old.pdf") NIL NIL "base64" 7800 NIL ("attachment" ("filename*" "utf-8''Gr%C3%BC%C3%9Fe.pdf")) NIL NIL)`;
  const mail = `("message" "rfc822" NIL NIL NIL "7bit" 900 (NIL NIL) ${text('plain')} 20 NIL ("attachment" NIL) NIL NIL)`;
  const all = await of(
    `((${text('plain')}${text('html')} "alternative" NIL NIL NIL)${file}${mail} "mixed" NIL NIL NIL)`,
  );
  assert.deepEqual(
    all.map((p) => [p.section, p.type, p.name, p.isAttached, sizeOf(p)]),
    [
      ['1.1', 'text/plain', '', false, 9],
      ['1.2', 'text/html', '', false, 9],
      ['2', 'application/pdf', 'Grüße.pdf', true, 5700],
      ['3', 'message/rfc822', '', true, 900],
    ],
  );
  for (const odd of ['NIL', '()', '("text")', '(NIL NIL)', '((NIL) "mixed")'])
    assert.ok((await of(odd)).length <= 1, odd);
  const cut = new Map([
    ['name*0*', "iso-8859-1'de'Gr%FC"],
    ['name*1', 'n.pdf'],
  ]);
  assert.equal(paramOf(cut, 'name'), 'Grün.pdf');
  assert.equal(paramOf(new Map([['name', '=?utf-8?Q?a=C3=A4?=']]), 'name'), 'aä');
});

test('imap.parts: a file that goes out from here is read under the very name that was approved', () => {
  const data = Buffer.from('x');
  for (const name of [
    ...['café.pdf', '契約書.pdf', 'plan "1"; b.pdf', "it's 100%.pdf", '👩‍🚀.pdf', 'file'],
    // With each of its spaces, and with the sign for a letter that nobody could read, which can stand in a name.
    ...['a  b   c.pdf', 'é  b.pdf', 'plan \ufffd.pdf', '\ufffd.pdf'],
    // As long as the contract allows it, in letters that need two places each.
    `${'👩'.repeat(125)}.pdf`,
    `${'契約書'.repeat(83)}.pdf`,
  ]) {
    const raw = writtenOut({
      ...{ from: { address: 'sam@firm.example', name: null }, to: ['dana@firm.example'], cc: [], bcc: [] },
      ...{ subject: 'The file', key: 'act_01JZ0000000000000000000000', at: 0, text: data },
      files: [{ name, mediaType: 'application/pdf', data }],
    }).toString('latin1');
    const [, said = ''] = /Content-Disposition: attachment; ((?:.|\r\n )*)/.exec(raw) ?? [];
    // As a server tells of it: each name of a value, and then the value, without the quotes.
    const params = [...said.matchAll(/([\w*]+)=(?:"([^"]*)"|([^;\s]*))/g)].flatMap(
      ([, key = '', quoted, bare = '']) => [key, quoted ?? bare],
    );
    const [part] = partsOf([
      ...['application', 'pdf', null, null, null, 'base64', '4', null],
      ...[['attachment', params], null, null],
    ]);
    assert.equal(part?.name, name);
  }
  // One that cannot be read says less than the plain one.
  const broken = new Map([
    ['filename', 'a.pdf'],
    ['filename*', "utf-8''"],
  ]);
  assert.equal(paramOf(broken, 'filename'), 'a.pdf');
  broken.set('filename*', "utf-8''%FF.pdf");
  assert.equal(paramOf(broken, 'filename'), 'a.pdf');
});

test('imap.parts: a subject that goes out from here is read as the very one that was approved', () => {
  const data = Buffer.from('x');
  for (const subject of [
    'a  b   c',
    'Größe  1',
    'x'.repeat(1500),
    'é '.repeat(700).trim(),
    '👩‍🚀'.repeat(300),
  ]) {
    const raw = writtenOut({
      ...{ from: { address: 'sam@firm.example', name: null }, to: ['dana@firm.example'], cc: [], bcc: [] },
      ...{ subject, key: 'act_01JZ0000000000000000000000', at: 0, text: data, files: [] },
    });
    const line = linesOf(raw).find((l) => l.name === 'Subject');
    assert.equal(subjectOf(line?.value ?? ''), subject);
  }
});

test('imap.parts: bytes and lines as they were before they were sent', () => {
  assert.equal(unpacked(b('R3L8\r\n3w=='), 'base64').toString('latin1'), 'Grü\xdf');
  assert.equal(unpacked(b('a=20b=\r\nc =3D  \r\nd'), 'quoted-printable').toString(), 'a bc =\r\nd');
  assert.equal(unpacked(b('=20'), '8bit').toString(), '=20');
  assert.deepEqual(linesOf(b('From: a@x.example\r\nReferences: <1@x>\r\n\t<2@x>\r\nno line\r\n\r\n')), [
    { name: 'From', value: 'a@x.example' },
    { name: 'References', value: '<1@x> <2@x>' },
  ]);
});
