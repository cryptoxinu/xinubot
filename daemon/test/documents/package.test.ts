import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DocFault } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import { relations } from '../fixtures/workbooks/book.ts';
import { type Part, writeZip } from '../fixtures/workbooks/zip.ts';

const rels = (target: string, more = ''): Part => [
  'xl/_rels/workbook.xml.rels',
  `<Relationships><Relationship Id="r1" Type="http://x/worksheet" Target="${target}"${more}/></Relationships>`,
];
const textOf = async (p: Package, part: string): Promise<string> => {
  let text = '';
  await p.xml(part, { text: (t) => (text += t) });
  return text;
};
const refused = async (bytes: Buffer, code: string, words: RegExp, part?: string): Promise<void> => {
  await assert.rejects(
    async () => {
      const p = await Package.open(bytes);
      if (part !== undefined) await textOf(p, part);
    },
    (e) => e instanceof DocFault && e.code === code && words.test(e.message),
    `${code} ${String(words)}`,
  );
};

test('package: parts and relations are read, also in the wide form and in another encoding', async () => {
  for (const wide of [false, true]) {
    const p = await Package.open(
      writeZip([['xl/workbook.xml', '<a>one<b>&amp; two</b></a>'], rels('../xl/s.xml')], { wide }),
    );
    assert.equal(await textOf(p, 'XL/Workbook.xml'), 'one& two');
    assert.deepEqual(p.relations('xl/workbook.xml'), [{ id: 'r1', type: 'worksheet', part: 'xl/s.xml' }]);
  }
  const wide = Buffer.from('\ufeff<a>Größe</a>', 'utf16le');
  assert.equal(await textOf(await Package.open(writeZip([['a.xml', wide]])), 'a.xml'), 'Größe');
  const out = await Package.open(writeZip([rels('http://example.invalid/a', ' TargetMode="External"')]));
  assert.equal(out.relations('xl/workbook.xml')[0]?.part, null, 'an address is no part');
});

test('open.limits: what is over a limit or could mean two things ends the reading, before it takes room', async () => {
  const blank = Buffer.alloc(3 * 1024 * 1024, 0x20);
  await refused(writeZip([['a.xml', blank]]), 'too_large', /200 times/);
  // The directory says that it is small. What counts is what comes out.
  await refused(
    writeZip([['a.xml', blank]], { claims: () => 10 }),
    'invalid_file',
    /longer than it says/,
    'a.xml',
  );
  await refused(writeZip([['a.xml', 'x']], { claims: () => 401 * 1024 * 1024 }), 'too_large', /400 MB/);
  const many = Array.from({ length: 3000 }, (_, i): Part => [`p${i}.xml`, '']);
  await refused(writeZip(many), 'too_large', /3000 parts/);
  for (const [a, b] of [
    ['xl/a.xml', 'XL/A.xml'],
    ['a/é.xml', 'a/e\u0301.xml'],
    ['a/b', 'a\\b'],
    ['/a', 'a'],
  ] as const)
    await refused(
      writeZip([
        [a, '1'],
        [b, '2'],
      ]),
      'invalid_file',
      /one name/,
    );
  await refused(writeZip([['../a.xml', '1']]), 'invalid_file', /outside/);
  for (const target of ['../../a.xml', '/../a.xml', 'file:///etc/hosts', '//host/a', '..%2f..%2fa.xml'])
    await refused(writeZip([rels(target)]), 'invalid_file', /leaves the package/);
  // LibreOffice writes one step too many in the list of the package itself, which leads nowhere else.
  const saved = await Package.open(
    writeZip([
      ['_rels/.rels', relations([['r1', 'customXml', '../customXml/item1.xml']])],
      ['customXml/item1.xml', '<a/>'],
    ]),
  );
  assert.equal(saved.related('', 'customXml'), 'customXml/item1.xml');
  const deep = (n: number): string => '<a>'.repeat(n) + '</a>'.repeat(n);
  assert.equal(await textOf(await Package.open(writeZip([['a.xml', deep(64)]])), 'a.xml'), '');
  await refused(writeZip([['a.xml', deep(65)]]), 'too_large', /deeper than 64/, 'a.xml');
  await refused(writeZip([['a.xml', '<!DOCTYPE a><a/>']]), 'invalid_file', /type definition/, 'a.xml');
  for (const text of ['<a>&lol;</a>', '<a><b></a>', '<a>', '<a x=1/>', '<a>\xff</a>'])
    await refused(
      writeZip([['a.xml', Buffer.from(text, 'latin1')]]),
      'invalid_file',
      /no sound XML/,
      'a.xml',
    );
  await refused(writeZip([['a.xml', '<a/>']], { locked: true }), 'unsupported', /password/);
});

test('open.limits: a package that is cut, overlaps or was changed is refused', async () => {
  const good = writeZip([
    ['a.xml', '<a>text</a>'],
    ['b.xml', '<b/>'],
  ]);
  await refused(good.subarray(0, good.length - 5), 'invalid_file', /no whole package/);
  await refused(Buffer.from('not a zip at all, but long enough'), 'invalid_file', /no whole package/);
  const first = good.readUInt32LE(good.length - 6);
  const changed = (at: number, value: number): Buffer => {
    const b = Buffer.from(good);
    b.writeUInt32LE(value, at);
    return b;
  };
  await refused(changed(first + 16, 7), 'invalid_file', /not whole/, 'a.xml');
  // The second part begins where the first one lies.
  const second = first + 46 + 5;
  await refused(changed(second + 42, 0), 'invalid_file', /two names/);
  await refused(changed(first + 20, 400), 'invalid_file', /overlap/);
  for (let i = 0; i < good.length; i++) {
    const b = Buffer.from(good);
    b[i] = (b[i] ?? 0) ^ 0xff;
    await Package.open(b).then(
      (p) =>
        Promise.all(p.names.map((n) => textOf(p, n).catch((e: unknown) => assert.ok(e instanceof DocFault)))),
      (e: unknown) => assert.ok(e instanceof DocFault, `byte ${i}: ${String(e)}`),
    );
  }
});
