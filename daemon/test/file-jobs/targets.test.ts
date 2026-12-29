import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { census } from '../../src/file-jobs/checks/census.ts';
import { besidePages } from '../../src/documents/pdf/beside.ts';
import { laidOver, whyUnsure } from '../../src/documents/pdf/laid.ts';
import type { PageMark, PathMark, Rect } from '../../src/documents/pdf/marks.ts';
import { checkAlone, picturesAlone } from '../../src/documents/pdf/pictures.ts';
import { openPdf } from '../../src/documents/pdf/read.ts';
import { inLines, inWords, together } from '../../src/file-jobs/checks/places.ts';
import { hitsIn, targetOf } from '../../src/documents/pdf/targets.ts';
import { isBlack } from '../../src/file-jobs/picture.ts';
import { line } from './support/desk.ts';
import { A4, type Dots, made, picturePdf, png, scanPdf, textPdf } from './support/pdfs.ts';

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

describe('what stands beside the pages of a file', () => {
  const NAME = ['Anna Muster'];
  const file = (object: string, stream?: Buffer): Buffer =>
    Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n${object}\n`),
      ...(stream === undefined ? [] : [Buffer.from('stream\n'), stream, Buffer.from('\nendstream\n')]),
      Buffer.from('endobj\nstartxref\n9\n%%EOF\n'),
    ]);
  const packed = (text: string): Buffer => deflateSync(Buffer.from(text, 'latin1'));
  const FLATE = '<< /Filter /FlateDecode >>';
  const PART = 'it stands in a hidden part';
  const hidden = async (bytes: Buffer, gone = NAME): Promise<string[]> =>
    (await besidePages(bytes, gone)).hidden;

  it('nothing is there, and then nothing is said', async () => {
    assert.deepEqual(await hidden(file('<< /Title (a letter) >>')), []);
    assert.deepEqual(await besidePages(await textPdf(['a page']), NAME), { hidden: [], unclear: [] });
    assert.deepEqual(await besidePages(await scanPdf([1, 2]), NAME), { hidden: [], unclear: [] });
  });
  it('a target is found in every way in which a PDF writes a text, packed or not', async () => {
    const wide = Buffer.from('\ufeffAnna Muster', 'utf16le').swap16();
    const octal = [...'Muster'].map((c) => `\\${c.charCodeAt(0).toString(8)}`).join('');
    for (const bytes of [
      file('<< /Title (Anna Muster) >>'),
      file(`<< /Title <${wide.toString('hex')}> >>`),
      file(`<< /Title (Anna ${octal}) >>`),
      file(`<< /Title (Anna Mus\\\nter) >>`),
      file(FLATE, packed('<xmp>Muster, Anna</xmp>')),
      file(FLATE, packed(`<< /Title (Anna ${octal}) >>`)),
      file(FLATE, deflateSync(Buffer.concat([Buffer.from('<< /Title ('), wide, Buffer.from(') >>')]))),
    ])
      assert.deepEqual(await hidden(bytes), [PART], bytes.toString('latin1'));
  });
  it('attachments, scripts and earlier states are found, also where their names are written with numbers', async () => {
    const places: [Buffer, RegExp][] = [
      [file('<< /Names << /EmbeddedFiles 2 0 R >> >>'), /attachment/],
      [file('<< /Names << /Embedded#46iles 2 0 R >> >>'), /attachment/],
      [file(FLATE, packed('<< /Type /#46ilespec /F (a) >>')), /attachment/],
      [file('<< /S /JavaScript /JS (x) >>'), /script/],
      [Buffer.concat([file('<< >>'), Buffer.from('startxref\n9\n%%EOF\n')]), /earlier state/],
    ];
    for (const [bytes, why] of places) assert.match((await hidden(bytes)).join(), why);
  });
  it('the remarks of a photo are read, and its dots are not taken for words', async () => {
    const photo = '<< /Subtype /Image /Filter /DCTDecode >>';
    const dots = Buffer.concat([Buffer.from([0xff, 0xda]), Buffer.alloc(9_000, 7)]);
    const remark = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('Exif Anna Muster')]);
    assert.deepEqual(await hidden(file(photo, Buffer.concat([remark, dots]))), [PART]);
    // Two letters stand in the numbers of any font by chance, and in a text they count.
    const font = Buffer.from('....Bo....');
    assert.deepEqual(await hidden(file('<< /Length1 10 >>', font), ['Bo']), []);
    assert.deepEqual(await hidden(file('<< /Title ( Bo ) >>'), ['Bo']), [PART]);
  });
  it('what cannot be looked into is named, and is not taken for good', async () => {
    const unclear = async (bytes: Buffer): Promise<string> =>
      (await besidePages(bytes, NAME)).unclear.join('; ');
    assert.match(await unclear(file('<< /Filter /LZWDecode >>', Buffer.from('????'))), /cannot be unpacked/);
    assert.match(await unclear(file(FLATE, Buffer.from('no such packing'))), /cannot be unpacked/);
    // Half a megabyte that would become a hundred: a trap, and no more of it is unpacked than a part may be.
    assert.match(await unclear(file(FLATE, deflateSync(Buffer.alloc(100_000_000)))), /cannot be unpacked/);
    const stepped = '<< /Filter /FlateDecode /DecodeParms << /Predictor 12 >> >>';
    assert.match(await unclear(file(stepped, packed('Anna'))), /cannot be unpacked/);
    assert.match(await unclear(file('<< /OCProperties << /OCGs [2 0 R] >> >>')), /has layers/);
    const inline = 'q BI /W 2 /H 2 /BPC 8 /CS /G ID .... EI Q';
    assert.match(await unclear(file(FLATE, packed(inline))), /among the steps of a page/);
    assert.match(await unclear(file('<< >>')), /cannot be followed/);
    const noted = await made((pdf) => {
      pdf.addPage(A4);
      pdf.getForm().createTextField('tenant').addToPage(pdf.addPage(A4));
    });
    assert.match(await unclear(noted), /lie over page 2$/);
  });
});

describe('what lies under something else on a page', () => {
  const picture: PageMark = {
    ...{ is: 'picture', rect: [0, 0, 595, 842], on: null },
    ...{ matrix: [595, 0, 0, 842, 0, 0], given: null, ink: 0 },
  };
  const box = (rect: Rect, points = 4): PathMark => ({
    ...{ is: 'path', rect, on: null, fill: 0, stroke: null, width: 0 },
    courses: [{ points: Array.from({ length: 2 * points }, () => 0), isClosed: true }],
  });
  const why = (marks: PageMark[], ...steps: string[]): string | null => whyUnsure(marks, new Set(steps));

  it('one flat picture and boxes beside it hide nothing', () => {
    assert.equal(why([picture]), null);
    assert.equal(why([box([0, 0, 595, 842]), picture]), null);
    assert.equal(why([{ ...picture, rect: [0, 0, 300, 842] }, box([300, 0, 595, 842])]), null);
    assert.equal(why([box([0, 0, 100, 100]), box([0, 0, 100, 100])]), null, 'two rules, and no letters');
  });
  it('a box over a picture, a second picture, a remark and letters that were drawn are named', () => {
    assert.match(why([picture, box([60, 700, 260, 730])]) ?? '', /drawn over its picture/);
    assert.match(why([picture, picture]) ?? '', /more than one picture/);
    assert.match(why([{ ...picture, on: 'stamp' }]) ?? '', /a remark, a stamp or a field/);
    const letter = box([60, 700, 70, 710], 40);
    assert.match(why([letter, box([50, 690, 200, 720])]) ?? '', /drawn over its lines/);
    assert.equal(why([letter, { ...letter, rect: [69, 700, 79, 710] }]), null, 'one letter beside another');
    assert.match(why([picture], 'shadingFill') ?? '', /a shade/);
  });
  it('in a file: a scan with a box over it is named with its page, and a scan alone is not', async () => {
    const bytes = await made(async (pdf) => {
      for (const isCovered of [false, true]) {
        const page = pdf.addPage(A4);
        page.drawImage(await pdf.embedPng(png(20, 28, [90, 200, 100])), {
          ...{ x: 0, y: 0, width: A4[0], height: A4[1] },
        });
        if (isCovered) page.drawRectangle({ x: 60, y: 700, width: 200, height: 30 });
      }
    });
    assert.deepEqual(await laidOver(bytes, 1, 2), [{ page: 2, why: 'something is drawn over its picture' }]);
    assert.deepEqual(await laidOver(bytes, 1, 1), []);
    assert.deepEqual(await laidOver(await textPdf(['words']), 1, 1), []);
  });
  it('each picture of a file gets a page of its own, bare of what covers it', async () => {
    const bytes = await made(async (pdf) => {
      const page = pdf.addPage(A4);
      for (const [i, colour] of [90, 120].entries())
        page.drawImage(await pdf.embedPng(png(20, 28, [colour, 200, 100])), {
          ...{ x: 60, y: 400 * i, width: 200, height: 280 },
        });
      page.drawRectangle({ x: 0, y: 0, width: A4[0], height: A4[1] });
    });
    const alone = await picturesAlone(bytes);
    assert.equal(await checkAlone(bytes, alone), 2);
    assert.equal((await openPdf(alone)).count, 2);
    assert.deepEqual(await laidOver(alone, 1, 2), []);
    const none = await textPdf(['words']);
    assert.equal(await checkAlone(none, await picturesAlone(none)), 0);
    await assert.rejects(checkAlone(bytes, none), /a picture is missing/);
  });
});
