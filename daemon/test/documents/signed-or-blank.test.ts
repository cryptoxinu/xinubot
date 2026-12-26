import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';
import { ownersPart } from '../../src/documents/pdf/read.ts';
import { asks, carried, draws, over, painted, placeOf, scrawl } from './support/hands.ts';
import { madeForm } from './support/made.ts';
import { refuses } from './support/books.ts';

type Draw = (pdf: PDFDocument) => void;
type Answer = 'signed' | 'cannot tell' | 'not signed';

const says =
  (words: string, x: number, y: number, size = 10): Draw =>
  (pdf) =>
    void pdf.getPage(0).drawText(words, { x, y, size });
/** Letters that lean, as a program sets a name for a signature. */
const inItalics =
  (words: string, x: number, y: number): Draw =>
  (pdf) =>
    void pdf
      .getPage(0)
      .drawText(words, { x, y, size: 14, font: pdf.embedStandardFont(StandardFonts.TimesRomanItalic) });
const lines =
  (content: string): Draw =>
  (pdf) =>
    draws(pdf, content);
const all =
  (...draw: Draw[]): Draw =>
  (pdf) =>
    draw.forEach((d) => d(pdf));
/** A pen that notes its place after each step of this length, along waves. */
const pen = ([left = 0, bottom = 0, right = 0, top = 0]: readonly number[], step: number): Draw => {
  const [middle, high] = [(bottom + top) / 2, (top - bottom) / 2];
  const points = Array.from({ length: Math.floor((right - left) / step) }, (_, i) => {
    const x = left + i * step;
    return `${x.toFixed(3)} ${(middle + high * Math.sin((x - left) / 3)).toFixed(3)} ${i === 0 ? 'm' : 'l'}`;
  });
  return lines(`q 1 w ${points.join(' ')} S Q`);
};
/** The same line, with each step written as a line of its own. */
const pieces = ([left = 0, bottom = 0, right = 0]: readonly number[]): Draw => {
  const at = (x: number): string => `${x} ${(bottom + 8 + 6 * Math.sin((x - left) / 3)).toFixed(3)}`;
  const steps = Array.from({ length: right - left }, (_, i) => `${at(left + i)} m ${at(left + i + 1)} l S`);
  return lines(`q 1 w ${steps.join(' ')} Q`);
};
const ring = (x: number, y: number, r: number): string => {
  const k = r * 0.5523;
  return `${x + r} ${y} m ${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} c ${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} c ${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} c ${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} c h S`;
};
/** A frame with round corners. Its last side is drawn by going back to the start. */
const roundFrame = (l: number, b: number, r: number, t: number): string =>
  `${l + 6} ${b} m ${r - 6} ${b} l ${r - 3} ${b} ${r} ${b + 3} ${r} ${b + 6} c ${r} ${t - 6} l ${r} ${t - 3} ${r - 3} ${t} ${r - 6} ${t} c ${l + 6} ${t} l ${l + 3} ${t} ${l} ${t - 3} ${l} ${t - 6} c ${l} ${b + 6} l ${l} ${b + 3} ${l + 3} ${b} ${l + 6} ${b} c h S`;
const rule = (from: number, to: number, y: number): string => `q 0.5 w ${from} ${y} m ${to} ${y} l S Q`;
const mark = (l: number, b: number, r: number, t: number): Draw => lines(scrawl([l, b, r, t]));
/** The words of a caption, 6 points high, as a scanner sees them: letters that stand apart. */
const scannedWords =
  (l: number, b: number, count: number) =>
  (x: number, y: number): boolean => {
    const i = Math.floor((x - l) / 6);
    const [dx, dy] = [(x - l) % 6, y - b];
    return i >= 0 && i < count && dy >= 0 && dy < 6 && dx < 4 && (dx < 1 || dy < 1 || (dy > 3 && dy < 4));
  };

/** Without any field for it: the caption stands at 50, 300, and the bot fills in the name further up. */
const onPaper: [string, Answer, Draw][] = [
  ['nothing', 'not signed', says('Signature', 50, 300)],
  [
    'in a box below its caption',
    'signed',
    all(says('Signature', 54, 300), lines('q 50 250 200 62 re S Q'), mark(80, 260, 170, 285)),
  ],
  [
    'as a picture below its caption',
    'signed',
    all(says('Signature', 54, 300), (pdf) =>
      painted(pdf, [80, 255, 180, 290], (x, y) => Math.abs(y - 272 - 10 * Math.sin(x / 5)) < 1.5),
    ),
  ],
  [
    'far right on a long line',
    'signed',
    all(says('Signature', 50, 300), lines(rule(100, 520, 298)), mark(330, 299, 420, 320)),
  ],
  ['far right without a line', 'signed', all(says('Signature', 50, 300), mark(330, 299, 420, 320))],
  [
    'above a long line, far from its start',
    'signed',
    all(says('Signature', 50, 300), lines(rule(50, 520, 312)), mark(290, 314, 380, 336)),
  ],
  ['high above the caption', 'cannot tell', all(says('Signature', 50, 300), mark(60, 348, 150, 370))],
  [
    'left of its caption',
    'signed',
    all(says('(Signature)', 300, 300), lines(rule(150, 290, 298)), mark(170, 299, 260, 320)),
  ],
  ['a pen with fine steps', 'signed', all(says('Signature', 50, 300), pen([120, 296, 220, 312], 0.25))],
  ['a pen with steps of 0.4', 'signed', all(says('Signature', 50, 300), pen([120, 296, 220, 312], 0.4))],
  ['a pen that writes each step alone', 'signed', all(says('Signature', 50, 300), pieces([120, 296, 220]))],
  ['small initials', 'signed', all(says('Initials', 50, 300), mark(100, 298, 111, 309))],
  [
    'said by a program',
    'signed',
    all(says('Signature', 50, 300), says('Digitally signed by Anna Muster', 110, 300, 7)),
  ],
  ...[
    'gez. Anna Muster',
    'Elektronisch unterschrieben von Anna Muster',
    'Digital signiert von Anna Muster',
    'Firmado digitalmente por ANNA MUSTER',
    'Sign\u00e9 \u00e9lectroniquement par Anna Muster',
    'Signed electronically by Anna Muster',
    'Signed by: Anna Muster',
    '/s/ Anna Muster',
  ].map((words): [string, Answer, Draw] => [words, 'signed', says(words, 60, 200)]),
  ['a name behind the colon', 'signed', says('Signature: Robin Example', 50, 300)],
  ['with /s/ behind By', 'signed', says('By: /s/ Robin Example', 50, 200)],
  ['with /s/ behind a sentence', 'signed', says('I agree. /s/ Robin Example', 50, 200)],
  ['small letters behind the colon', 'cannot tell', says('Signature: robin example', 50, 300)],
  [
    'small letters beside it',
    'cannot tell',
    all(says('Signature', 50, 300), inItalics('robin example', 130, 300)),
  ],
  ['a name behind an empty line', 'not signed', says('Signature: ____________ Robin Example', 50, 300)],
  ['a word of state', 'not signed', says('Signature: Not Received', 50, 300)],
  ['a sentence', 'not signed', says('Signed by both parties, the contract begins on 1 May.', 50, 300)],
  ['another thing of that name', 'not signed', says('Signature Dish: Paella Valenciana', 50, 300)],
  ['a pen line above a party', 'cannot tell', all(says('Tenant', 50, 200), mark(52, 214, 160, 236))],
  [
    'a picture between the end of a letter and a name',
    'cannot tell',
    all(says('Sincerely,', 50, 240), says('Robin Example', 50, 190), (pdf) =>
      painted(pdf, [50, 204, 150, 236], (x, y) => Math.abs(y - 220 - 10 * Math.sin(x / 5)) < 1.5),
    ),
  ],
  [
    'a logo in curves above the caption',
    'cannot tell',
    all(says('Signature', 50, 300), mark(60, 355, 150, 385)),
  ],
  [
    'a code to scan beside it',
    'cannot tell',
    all(says('Signature', 50, 300), (pdf) =>
      painted(pdf, [130, 290, 180, 340], (x, y) => (Math.floor(x / 3) * 7 + Math.floor(y / 3) * 5) % 4 < 2),
    ),
  ],
  ['a name beside it', 'cannot tell', all(says('Signature', 50, 300), inItalics('Robin Example', 130, 300))],
  [
    'a name on the line above',
    'cannot tell',
    all(says('Signature of tenant', 50, 300), says('Robin Example', 60, 314)),
  ],
  [
    'a name in the line below',
    'cannot tell',
    all(says('Signature of tenant', 50, 300), says('Robin Example', 50, 284)),
  ],
  [
    'a name printed below the line to sign on and its caption',
    'not signed',
    all(says('Signature of tenant', 50, 300), lines(rule(50, 250, 312)), says('Robin Example', 50, 284)),
  ],
  ['one stroke', 'cannot tell', all(says('Signature', 50, 300), lines('q 1 w 120 298 m 160 315 l S Q'))],
  [
    'a cross',
    'cannot tell',
    all(says('Signature', 50, 300), lines('q 1 w 120 298 m 132 310 l S 120 310 m 132 298 l S Q')),
  ],
  [
    'a line and a frame',
    'not signed',
    all(says('Signature', 54, 300), lines(`q 50 260 300 60 re S Q ${rule(110, 340, 298)}`)),
  ],
  ['a circle for a seal', 'not signed', all(says('Signature', 50, 300), lines(`q ${ring(180, 305, 25)} Q`))],
  ['a small circle', 'not signed', all(says('Signature', 50, 300), lines(`q ${ring(120, 303, 5)} Q`))],
  [
    'a frame with round corners',
    'not signed',
    all(says('Signature', 54, 300), lines(`q ${roundFrame(50, 250, 300, 315)} Q`)),
  ],
  ['what a program will fill in', 'not signed', says('Electronically signed by: Name of Applicant', 50, 300)],
  [
    'a caption in the next column',
    'not signed',
    all(says('Signature', 50, 300), says('Printed Name', 200, 300), says('Date', 400, 300)),
  ],
  [
    'its own words for who signs',
    'not signed',
    all(says('Signature', 50, 300), says('Authorized Representative', 50, 286)),
  ],
  [
    'handwriting beside another caption',
    'not signed',
    all(says('Address:', 50, 360), mark(110, 358, 220, 374), says('Signature', 50, 300)),
  ],
  ['a day beside it', 'not signed', all(says('Signature', 50, 300), says('Date 1 Dec 2026', 300, 300))],
];
/** In the field for it, 230 to 350 by 440 to 456. */
const inField: [string, Answer, Draw][] = [
  ['nothing', 'not signed', () => undefined],
  ['curves', 'signed', lines(scrawl(placeOf(1)))],
  ['a pen with fine steps', 'signed', pen([235, 442, 340, 454], 0.25)],
  ['small initials', 'signed', mark(240, 442, 251, 453)],
  ['the words of a program', 'signed', says('/s/ Anna Muster', 235, 444)],
  ...['Robin Example', 'RE', 'R.E.', 'Muster', 'robin example', 'i.A. Anna Muster'].map(
    (words): [string, Answer, Draw] => [words, 'cannot tell', says(words, 235, 444)],
  ),
  ...[
    'Gesetzlicher Vertreter',
    'Authorized Representative',
    'Managing Director',
    'Full name',
    'Unterschrift',
    'Sign here',
  ].map((words): [string, Answer, Draw] => [words, 'not signed', says(words, 235, 444, 6)]),
  ['a circle for a seal', 'not signed', lines(`q ${ring(290, 448, 25)} Q`)],
  ['a frame with round corners', 'not signed', lines(`q ${roundFrame(228, 438, 352, 458)} Q`)],
  // Nobody has read the words of the scan, so they may be anything.
  ['a scanned caption', 'cannot tell', (pdf) => painted(pdf, [0, 0, 595, 842], scannedWords(236, 446, 12))],
];

/** The answer of the writer and of the check together. */
async function judged(old: Buffer, field: string): Promise<{ is: Answer; notes: string }> {
  const { fixed, doubts } = await ownersPart(old);
  if (fixed.length > 0) {
    // Not even by an order, as it cannot be taken out.
    for (const onSigned of [undefined, 'take_out'] as const)
      await refuses(
        carried(old, {
          op: 'fill',
          fields: { [field]: 'x' },
          ...(onSigned === undefined ? {} : { onSigned }),
        }),
        /is part of page 1 itself .*blank form/,
        'needs_app',
      );
    return { is: 'signed', notes: '' };
  }
  const { answer } = await carried(old, { op: 'fill', fields: { [field]: 'x' } });
  const notes = (answer['notes'] as string[]).join('\n');
  const pictures = answer['pictures'] as string[];
  assert.equal(pictures.length > 0, doubts.length > 0);
  for (const p of pictures) assert.equal(Buffer.from(p, 'base64').subarray(1, 4).toString('latin1'), 'PNG');
  return { is: doubts.length > 0 ? 'cannot tell' : 'not signed', notes };
}
const table =
  (cases: [string, Answer, Draw][], made: (more: Draw) => Promise<Buffer>, field: string) => async () => {
    const wrong: string[] = [];
    for (const [name, wanted, draw] of cases) {
      const { is, notes } = await judged(await made(draw), field).catch((e: unknown) => {
        throw new Error(name, { cause: e });
      });
      if (is !== wanted) wrong.push(`${name}: "${is}" instead of "${wanted}"`);
      if (is === 'cannot tell') {
        assert.match(notes, /Nobody can tell from here whether somebody has signed: page 1/, name);
        assert.ok(!notes.includes('Nothing was signed'), name);
      }
    }
    assert.deepEqual(wrong, []);
  };

describe('pdf.signed_or_blank', () => {
  it(
    'on paper: signed only where it is sure, blank only where the place is empty, and else the owner looks',
    table(onPaper, (more) => madeForm(more), 'name'),
  );
  it(
    'in the field for a signature it is the same',
    table(inField, (more) => asks(['Amount', 'Signature'], {}, more), 'q0'),
  );
  it('by the word of the owner that a form is blank it is filled, and what stands there is named', async () => {
    const cases = [
      await asks(['Amount', 'Signature'], { q1: 'Robin Example' }),
      await asks(['Amount', 'Signature'], {}, lines(scrawl(placeOf(1)))),
      await asks(['Amount', 'Signature'], {}, (pdf) => void over(pdf, 'Stamp', placeOf(1))),
    ];
    for (const old of cases) {
      const { next, answer } = await carried(old, { op: 'fill', fields: { q0: 'x' }, onSigned: 'blank' });
      assert.ok(next.subarray(0, old.length).equals(old), 'all of the old form stands in it');
      const notes = (answer['notes'] as string[]).join('\n');
      assert.match(notes, /Left as it is, since the owner says that nobody has signed: .*"?(q1|page 1)/);
      assert.ok(!/Nothing was signed|signed again/.test(notes), notes);
    }
  });
  it('a page that is only a picture is named, and nobody says that nothing was signed', async () => {
    const old = await asks(['Amount', 'Signature'], {}, (pdf) => {
      const page = pdf.addPage([595, 842]);
      const { context } = pdf;
      const image = context.flateStream(Buffer.alloc(74 * 842, 0xa5), {
        ...{ Type: 'XObject', Subtype: 'Image', Width: 592, Height: 842 },
        ...{ ColorSpace: 'DeviceGray', BitsPerComponent: 1 },
      });
      page.node.setXObject(PDFName.of('Scan'), context.register(image));
      page.node.addContentStream(context.register(context.flateStream('q 592 0 0 842 0 0 cm /Scan Do Q')));
    });
    const { answer } = await carried(old, { op: 'fill', fields: { q0: 'x' } });
    const notes = (answer['notes'] as string[]).join('\n');
    assert.match(notes, /Page 2 is only a picture; look whether somebody has signed there\./);
    assert.ok(!notes.includes('Nothing was signed'));
    assert.equal((answer['pictures'] as string[]).length, 1);
  });
});
