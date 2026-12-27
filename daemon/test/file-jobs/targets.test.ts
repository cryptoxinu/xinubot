import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { census } from '../../src/file-jobs/checks/census.ts';
import { hiddenIn } from '../../src/file-jobs/checks/hidden.ts';
import { inLines, inWords, together } from '../../src/file-jobs/checks/places.ts';
import { hitsIn, targetOf } from '../../src/file-jobs/checks/targets.ts';
import { isBlack } from '../../src/file-jobs/picture.ts';
import { line } from './support/desk.ts';
import { type Dots, picturePdf, textPdf } from './support/pdfs.ts';

const found = (target: string, text: string, isRecognised = false): string[] =>
  hitsIn(text, [targetOf(target)], isRecognised).map(({ from, to }) => text.slice(from, to));
const has = (target: string, text: string): boolean => found(target, text).length > 0;

describe('a target is found in every form in which it is usually written', () => {
  it('a name', () => {
    for (const text of [
      ...['Anna Muster', 'ANNA MUSTER', 'Muster, Anna', 'A. Muster', 'AnnaMuster', 'Anna  Muster'],
      ...['Anna B. Muster', 'Anna Berta Muster', 'Anna\nMuster', 'Anna Musters', 'Anna\u00adMuster'],
    ])
      assert.ok(has('Anna Muster', `to ${text}, today`), text);
    for (const text of ['Anna and Muster', 'Hanna Mustermann', 'Anna', 'Musterung'])
      assert.ok(!has('Anna Muster', text), text);
  });
  it('letters with marks, and the two ways to write them', () => {
    for (const text of ['Jörg Müller', 'Joerg Mueller', 'Jorg Muller', 'JO\u0308RG MU\u0308LLER'])
      assert.ok(has('Jörg Müller', text), text);
    assert.ok(has('Strasse', 'Straße'));
  });
  it('a number with any marks between its figures, also inside a longer one', () => {
    for (const text of ['4417-1234-5678', '4417 1234 5678', '441712345678', 'DE44171234567890'])
      assert.ok(has('4417 1234 5678', text), text);
    assert.ok(!has('4417 1234 5678', '4417 1234 5679'));
  });
  it('one word is no part of a longer word, and a number of few figures is no part of a longer one', () => {
    assert.ok(!has('Rose', 'Rosenheim and prose'));
    assert.ok(has('Rose', 'the Rose'));
    assert.ok(!has('12', '1204'));
    assert.ok(has('12', 'No. 12'));
  });
  it('signs that are taken for each other count only where a program has read them off a picture', () => {
    assert.deepEqual(found('Bill Sole', 'B1ll 5ole', true), ['B1ll 5ole']);
    assert.deepEqual(found('Bill Sole', 'B1ll 5ole'), []);
  });
  it('one sign is no target', () => {
    for (const text of ['a', ' . ', ''])
      assert.throws(() => targetOf(text), { code: 'invalid_argument' }, text);
  });
});

describe('the places of a target', () => {
  const NAME = [targetOf('Anna Muster')];
  const word = (text: string, left: number, top = 0.1) => ({
    text,
    area: { left, top, right: left + 0.08, bottom: top + 0.02 },
  });
  it('two words on a line are one place, with the blank between them, and on two lines two', () => {
    const one = inWords([word('Dear', 0.1), word('Anna', 0.2), word('Muster,', 0.3)], NAME);
    assert.deepEqual([one.count, one.located, one.areas.length], [1, 1, 1]);
    assert.deepEqual([one.areas[0]?.left, one.areas[0]?.right], [0.2, 0.38]);
    const two = inWords([word('Anna', 0.8), word('Muster', 0.1, 0.13)], NAME);
    assert.deepEqual([two.count, two.areas.length], [1, 2]);
  });
  it('a word without a place is counted and not located', () => {
    const all = inWords([word('Anna', 0.2), { text: 'Muster' }], NAME);
    assert.deepEqual([all.count, all.located], [1, 0]);
  });
  it('of a line that was read off a picture only the part with the name goes, with room at both ends', () => {
    const { areas } = inLines([line('Dear Anna Muster, the rent is 900 euros')], NAME);
    const [area, ...more] = areas;
    assert.deepEqual(more, []);
    assert.ok(area !== undefined && area.left > 0.1 && area.right < 0.6, JSON.stringify(area));
    assert.ok(area.left <= 0.1 + (0.7 * 5) / 39 && area.right >= 0.1 + (0.7 * 16) / 39);
  });
  it('the same place found twice stands once on the list, and one of the owner stays as it was drawn', () => {
    const area = { left: 0.2, top: 0.1, right: 0.4, bottom: 0.12 };
    const all = together([
      { page: 2, area, by: 'owner' },
      { page: 2, area, by: 'text' },
      { page: 2, area: { ...area, left: 0.21 }, by: 'picture' },
      { page: 1, area, by: 'text' },
    ]);
    assert.deepEqual(
      all.map((p) => [p.page, p.by]),
      [
        [1, 'text'],
        [2, 'text'],
        [2, 'owner'],
      ],
    );
    assert.deepEqual(all[2]?.area, area);
    assert.ok((all[1]?.area.left ?? 1) < 0.2);
  });
});

test('a place is black only when every dot in it is', async () => {
  const [wide, high] = [100, 100];
  const dots = Buffer.alloc(wide * high * 3, 200);
  for (let y = 20; y < 40; y++) dots.fill(0, (y * wide + 10) * 3, (y * wide + 60) * 3);
  const drawn = { bytes: deflateRawSync(dots), size: [wide, high] as const };
  assert.equal(await isBlack(drawn, [[0.1, 0.2, 0.6, 0.4]]), true);
  assert.equal(await isBlack(drawn, [[0.1, 0.2, 0.7, 0.4]]), false);
  assert.equal(await isBlack(drawn, [[0.1, 0.2, 0.101, 0.201]]), false, 'too small to be seen');
  dots.fill(255, (30 * wide + 30) * 3, (30 * wide + 31) * 3);
  assert.equal(await isBlack({ ...drawn, bytes: deflateRawSync(dots) }, [[0.1, 0.2, 0.6, 0.4]]), false);
});

test('the file of the Mac is followed to its last byte, and anything else is named', async () => {
  const page: Dots = { size: [100, 100], wide: 10, high: 10, dots: Buffer.alloc(300, 9) };
  assert.deepEqual(await census(picturePdf([page, page])), { pages: 2, pictures: 2, residues: [] });
  assert.notDeepEqual((await census(await textPdf(['one']))).residues, []);
  const cut = picturePdf([page]).subarray(0, -40);
  assert.match((await census(cut)).residues.join(), /cannot be followed/);
  assert.match((await census(Buffer.from('no pdf'))).residues.join(), /cannot be followed/);
});

test('what stands beside the pages of a file is found, packed or not', async () => {
  const NAME = [targetOf('Anna Muster')];
  const file = (object: string, stream?: Buffer): Buffer =>
    Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n${object}\n`),
      ...(stream === undefined ? [] : [Buffer.from('stream\n'), stream, Buffer.from('\nendstream\n')]),
      Buffer.from('endobj\nstartxref\n9\n%%EOF\n'),
    ]);
  const packed = deflateSync(Buffer.from('<xmp>Muster, Anna</xmp>'));
  const wide = Buffer.from('\ufeffAnna Muster', 'utf16le').swap16().toString('hex');
  assert.deepEqual(await hiddenIn(file('<< /Title (a letter) >>'), NAME), []);
  assert.deepEqual(await hiddenIn(await textPdf(['a page']), NAME), []);
  const places: [Buffer, RegExp][] = [
    [file('<< /Title (Anna Muster) >>'), /hidden part/],
    [file(`<< /Title <${wide}> >>`), /hidden part/],
    [file('<< /Filter /FlateDecode >>', packed), /hidden part/],
    [file('<< /Names << /EmbeddedFiles 2 0 R >> >>'), /attachment/],
    [file('<< /S /JavaScript /JS (x) >>'), /script/],
    [file('<< /Filter /LZWDecode >>', Buffer.from('????')), /cannot be read/],
    [Buffer.concat([file('<< >>'), Buffer.from('startxref\n9\n%%EOF\n')]), /earlier state/],
  ];
  for (const [bytes, why] of places) assert.match((await hiddenIn(bytes, NAME)).join(), why);
});
