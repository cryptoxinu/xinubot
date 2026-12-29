import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PDFDocument } from '@cantoo/pdf-lib';
import { ownersPart, valuesIn } from '../../src/documents/pdf/read.ts';
import { refuses } from './support/books.ts';
import { asks, fill, fillSigned, over, placeOf } from './support/hands.ts';
import { madeForm } from './support/made.ts';

/** A form of captions and fields that stand anywhere: `[words, x, y]` and `{ name: [x, y, wide, value] }`. */
const laid = (
  words: readonly (readonly [string, number, number])[],
  fields: Record<string, readonly [number, number, number, string?]>,
): Promise<Buffer> =>
  madeForm((pdf: PDFDocument) => {
    const [page, form] = [pdf.getPage(0), pdf.getForm()];
    for (const [text, x, y] of words) page.drawText(text, { x, y, size: 8 });
    for (const [name, [x, y, width, value]] of Object.entries(fields)) {
      const field = form.createTextField(name);
      if (value !== undefined) field.setText(value);
      field.addToPage(page, { x, y, width, height: 16 });
    }
    form.updateFieldAppearances();
  });
const namesOf = async (old: Buffer): Promise<string[]> => [...(await ownersPart(old)).owners.keys()];

describe('pdf.hints', () => {
  it('initials and names that look like letters of a day or like small words are told of and stay', async () => {
    for (const typed of [
      ...[
        'MM',
        'DD',
        'TT',
        'JJ',
        'AA',
        'YY',
        'DE',
        'LE',
        'LA',
        'A',
        'D',
        'T',
        'A.D.',
        'M.M.',
        'AM',
        'TJ',
        'EL',
      ],
      ...['A. Kunde', 'A. Day', 'Data', 'Mm'],
    ])
      for (const caption of ['Initials', 'Handzeichen', 'Signature']) {
        const { next, answer } = await fillSigned(await asks(['Amount', caption], { q0: '100', q1: typed }), {
          q0: '9999',
        });
        const what = `${typed} under ${caption}`;
        assert.equal((await valuesIn(next)).get('q1'), typed, what);
        assert.match((answer['notes'] as string[]).join(), /Nobody can tell from here/, what);
      }
  });
  it('a whole pattern of a day, and words that ask, are a hint', async () => {
    for (const [caption, hint] of [
      ...['MM/DD/YYYY', 'TT.MM.JJJJ', 'dd-mm-yyyy', 'JJ/MM/AAAA', 'yyyy-mm-dd', 'MM/YYYY', 'Date'].map(
        (h) => ['Date of signature', h] as const,
      ),
      ...[
        'Sign here',
        'Signature of the applicant',
        'Hier bitte unterschreiben',
        'Initial here',
        'X',
        '\u2026',
      ].map((h) => ['Signature', h] as const),
      ['Datum, Unterschrift', 'Datum, Unterschrift'],
      ['Datum, Unterschrift', 'TT.MM.JJJJ, Unterschrift'],
    ] as const)
      if (hint !== 'X') await fill(await asks(['Amount', caption], { q0: '1', q1: hint }), { q0: '2' });
  });
});

describe('pdf.ordinary', () => {
  it('a form that nobody has signed is filled, whatever stands near the place for a signature', async () => {
    const names = [
      ...[
        ['Last name', 50, 460],
        ['First name', 230, 460],
        ['Initial', 410, 460],
        ['Amount', 50, 400],
      ],
    ] as [string, number, number][];
    const amount = [50, 380, 120, '100'] as const;
    const cases: Record<string, Buffer> = {
      'a middle name': await laid(names, {
        ...{
          last: [50, 440, 120, 'Muster'],
          first: [230, 440, 120, 'Anna'],
          mi: [410, 440, 40, 'J'],
          amount,
        },
      }),
      'the day of a birth over a signature': await laid(
        [
          ['Date of birth', 230, 460],
          ['Signature', 50, 440],
          ['Amount', 50, 400],
        ],
        { born: [230, 440, 120, '1.1.1980'], sign: [50, 420, 120], amount },
      ),
      'a day beside a place where nobody has signed': await laid(
        [
          ['Date', 230, 460],
          ['Signature', 50, 460],
          ['Amount', 50, 400],
        ],
        { day: [230, 440, 120, '1.1.2026'], sign: [50, 440, 120], amount },
      ),
      'the office of who signs': await asks(['Title of signatory / position'], { q0: 'Director' }, (pdf) =>
        pdf
          .getForm()
          .createTextField('amount')
          .addToPage(pdf.getPage(0), { x: 50, y: 100, width: 90, height: 16 }),
      ),
    };
    for (const [caption, text] of [
      ['Remarks', 'Signed by both parties in May'],
      ['Bemerkung', 'Unterzeichnet von beiden Seiten am 1.5.'],
      ['Remarks', 'Signed by Anna Muster'],
    ] as const)
      cases[text] = await laid(
        [
          [caption, 50, 460],
          ['Amount', 50, 400],
        ],
        { note: [50, 440, 250, text], amount },
      );
    for (const [name, old] of Object.entries(cases)) {
      const was = await valuesIn(old);
      const { next, answer } = await fill(old, { amount: '9999' }).catch((e: unknown) => {
        throw new Error(name, { cause: e });
      });
      assert.deepEqual(await valuesIn(next), new Map([...was, ['amount', '9999']]), name);
      assert.ok(!JSON.stringify(answer['notes']).includes('signed again'), name);
    }
  });
  it('a middle name and the day of a birth can be filled in, and the day beside a signature cannot', async () => {
    const old = await laid(
      [
        ['Last name', 50, 460],
        ['First name', 230, 460],
        ['M.I.', 410, 460],
        ['Date of birth', 230, 420],
        ['Signature', 50, 420],
        ['Date', 410, 420],
      ],
      {
        ...{ last: [50, 440, 120], first: [230, 440, 120], mi: [410, 440, 40] },
        ...{ sign: [50, 400, 120], born: [230, 400, 120], day: [410, 400, 80] },
      },
    );
    assert.deepEqual((await namesOf(old)).sort(), ['day', 'sign']);
    await fill(old, { mi: 'J', born: '1980-01-01' });
    await refuses(fill(old, { day: '2026-12-01' }), /when the owner tells you to sign/, 'needs_app');
  });
  it('a field that is only named Date is what its captions say, and that of the signature goes with it', async () => {
    const form = (caption: string): Promise<Buffer> =>
      laid(
        [
          ['Signature', 50, 460],
          [caption, 230, 460],
          ['Amount', 50, 400],
        ],
        {
          sign: [50, 440, 120, 'Robin Example'],
          Date1: [230, 440, 120, '1980-05-04'],
          amount: [50, 380, 120],
        },
      );
    for (const caption of ['Date of birth', 'Delivery date']) {
      const old = await form(caption);
      assert.deepEqual(await namesOf(old), ['sign'], caption);
      const { next } = await fillSigned(old, { amount: '5' });
      const now = await valuesIn(next);
      assert.deepEqual([now.get('sign'), now.get('Date1')], ['', '1980-05-04'], caption);
      assert.equal(
        (await valuesIn((await fill(next, { Date1: '1981-05-04' })).next)).get('Date1'),
        '1981-05-04',
      );
    }
    const signed = await form('Date');
    assert.deepEqual((await namesOf(signed)).sort(), ['Date1', 'sign']);
    assert.equal((await valuesIn((await fillSigned(signed, { amount: '5' })).next)).get('Date1'), '');
  });
  it('a day beside a signature that stands there goes with it, and the answer says what stood in it', async () => {
    const [words, fields] = [
      [
        ['Date', 230, 460],
        ['Signature', 50, 460],
        ['Amount', 50, 400],
      ] as const,
      {
        day: [230, 440, 120, '1.1.2026'],
        sign: [50, 440, 120, 'Robin Example'],
        amount: [50, 380, 120],
      } as const,
    ];
    const { next, answer } = await fillSigned(await laid(words, fields), { amount: '5' });
    assert.equal((await valuesIn(next)).get('day'), '');
    const notes = (answer['notes'] as string[]).join('\n');
    assert.match(notes, /Emptied as well.*"day".*1\.1\.2026/);
    assert.ok(!/Emptied as well.*Robin/.test(notes));
    // Also beside one that is drawn, and not beside one on another line.
    const drawn = await asks(
      ['Amount', 'Signature', 'Date', 'x', 'y', 'Date'],
      { q2: '1.1.26', q5: '2.2.26' },
      (pdf) => over(pdf, 'Ink', placeOf(1)),
    );
    const now = await valuesIn((await fillSigned(drawn, { q0: '5' })).next);
    assert.deepEqual([now.get('q2'), now.get('q5')], ['', '2.2.26']);
  });
  it('a mark that may be initials and may be something else stays and is told of', async () => {
    const old = await asks(['Amount', 'Initials'], { q1: 'x' });
    const { next, answer } = await fillSigned(old, { q0: '5' });
    assert.equal((await valuesIn(next)).get('q1'), 'x');
    assert.match((answer['notes'] as string[]).join('\n'), /Nobody can tell from here .*"q1": "x"/);
  });
});

describe('pdf.captions', () => {
  it('a request to sign counts beside another caption, and in more words', async () => {
    const more = [
      ...[
        'Signature Name',
        'Signature - Name',
        'Signature (print name below)',
        'Signature over printed name',
      ],
      ...['Initial each page', 'Initial and date', 'Signed as a deed by', 'Initials of tenant'],
    ];
    const { owners } = await ownersPart(await asks(more));
    assert.deepEqual(
      more.filter((_, i) => !owners.has(`q${i}`)),
      [],
    );
    const beside = await laid(
      [
        ['Seller', 60, 444],
        ['(Signature)', 100, 430],
        ['Robin Example', 40, 384],
        ['(Unterschrift)', 100, 370],
        ['Employee:', 55, 324],
        ['Sign here', 100, 340],
        ['Total', 70, 264],
        ['the signature of both parties is needed for this', 100, 250],
      ],
      { a: [100, 440, 150], b: [100, 380, 150], c: [100, 320, 150], d: [100, 260, 150] },
    );
    assert.deepEqual((await namesOf(beside)).sort(), ['a', 'b', 'c']);
  });
});
