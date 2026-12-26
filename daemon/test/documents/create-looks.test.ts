import assert from 'node:assert/strict';
import { test } from 'node:test';
import { piecesOf, textOf } from '../../src/documents/make/markdown.ts';
import type { NewSlide } from '../../src/documents/make/spec.ts';
import { Package } from '../../src/documents/package.ts';
import { readFile, refuses } from './support/books.ts';
import { keepToLookAt, madeFile } from './support/made.ts';

async function partOf(bytes: Buffer, name: string): Promise<string> {
  const p = await Package.open(bytes);
  return Buffer.concat(await Array.fromAsync(p.stream(name))).toString('utf8');
}
const textIn = async (bytes: Buffer): Promise<string> => {
  const { text = '' } = (await readFile(bytes, { part: 'text' })) as { text?: string };
  return text;
};
const deckOf = (...slides: NewSlide[]): Promise<Buffer> => madeFile({ kind: 'pptx', slides });
/** Points of height that a slide has below its title. */
const ROOM = 360;

test('deck.fits: twelve lines stand on a slide in smaller letters, and what is higher is refused', async () => {
  const line = (n: number): string => `Point ${n}: the beds are dug before the first frost`;
  const twelve = Array.from({ length: 12 }, (_, i) => line(i + 1));
  const table = [
    ['Bed', 'What grows', 'Metres'],
    ...Array.from({ length: 13 }, (_, i) => [`${i + 1}`, 'Beans', '4.5']),
  ];
  const long = [
    ['Work', 'Why'],
    ...Array.from({ length: 6 }, (_, i) => [
      `Task ${i + 1}`,
      'It has to be done before the ground is frozen, as the roots of the young trees need some weeks of rest in the soil. '
        .repeat(1)
        .trim(),
    ]),
  ];
  const deck = await deckOf(
    { title: 'Twelve points', bullets: twelve },
    { title: 'A full table', table },
    { title: 'Cells of two lines', table: long },
    { title: 'Lines and a table', bullets: twelve.slice(0, 5), table: table.slice(0, 6) },
    {
      title:
        'A title that needs both of the lines that there are for it on a slide with only a few words below it',
      bullets: ['  One under nothing', 'And one'],
    },
    {
      title: 'An opening whose title is so long that it is set in letters of a smaller size',
      subtitle: 'With words under it',
    },
  );
  keepToLookAt('full deck.pptx', deck);
  assert.match(await partOf(deck, 'ppt/slides/slide1.xml'), /<a:rPr[^>]* sz="1804"/);
  for (const n of [2, 3]) {
    const xml = await partOf(deck, `ppt/slides/slide${n}.xml`);
    const heights = [...xml.matchAll(/<a:tr h="(\d+)"/g)].map((m) => Number(m[1]) / 12_700);
    assert.ok(heights.reduce((a, b) => a + b, 0) <= ROOM, `slide ${n}`);
  }
  // At the size of the master nothing is stated, so that the owner can change it there.
  const plain = await partOf(
    await deckOf({ title: 'A', bullets: twelve.slice(0, 10) }),
    'ppt/slides/slide1.xml',
  );
  assert.doesNotMatch(plain, /spcBef/);

  await refuses(deckOf({ title: 'A', bullets: twelve, table: table.slice(0, 9) }), /higher than the slide/);
  const wordy = table.map((r) => [
    ...r,
    'a remark that is long enough to need more than one line in its cell. '.repeat(4),
  ]);
  await refuses(deckOf({ title: 'A', table: wordy }), /higher than the slide|part it/);
  await refuses(deckOf({ title: 'word '.repeat(60), bullets: ['a'] }), /title is too long/);
});

test('pdf.lines: no line begins with a comma or a full stop that belongs to the word before it', async () => {
  const link =
    'https://plots.example.org/spring/applications/2027/form?garden=riverside&bed=14&kind=herbs-and-vegetables&from=2027-03-01&until=2027-10-31';
  const markdown = [
    '# To the garden office',
    ...Array.from(
      { length: 30 },
      (_, i) => `${'Lorem '.repeat(i % 9)}${'we ask for **bed fourteen**, *near the water*. '.repeat(4)}`,
    ),
    `The form is at [our page](${link}), and it is short.`,
    `${link}`,
  ].join('\n\n');
  const pdf = await madeFile({ kind: 'pdf', markdown });
  keepToLookAt('letter with a long link.pdf', pdf);
  const lines = (await textIn(pdf)).split('\n');
  assert.ok(lines.length > 60, `${lines.length} lines`);
  assert.deepEqual(
    lines.filter((l) => /^\s*[,.;)]/.test(l)),
    [],
  );
});

const HEBREW =
  '# הצעה לגינה\n\nשלום לכולם, אנחנו מבקשים ערוגה ליד המים (מספר 14) ב-Riverside Park, בבקשה.\n\n- שני עצי תפוח\n- קומפוסט\n\n| עבודה | מחיר |\n|---|---|\n| שתילה | 240 EUR |\n| אדמה | 85 EUR |';
const ARABIC =
  '# طلب حديقة\n\nمرحبا، نطلب **الحوض رقم 14** قرب الماء في Riverside Park.\n\n1. شجرتا تفاح\n2. سماد';

test('right.word: Hebrew and Arabic run from right to left in Word, and a word of the west among them does not', async () => {
  for (const [name, markdown] of Object.entries({ hebrew: HEBREW, arabic: ARABIC })) {
    const word = await madeFile({ kind: 'docx', markdown });
    keepToLookAt(`${name}.docx`, word);
    const xml = await partOf(word, 'word/document.xml');
    for (const p of xml.match(/<w:p>.*?<\/w:p>/g) ?? [])
      assert.equal(/<w:bidi\/>/.test(p), /[\u0590-\u06ff]/.test(p), p);
    for (const [, looks = '', text = ''] of xml.matchAll(
      /<w:r>(?:<w:rPr>(.*?)<\/w:rPr>)?<w:t[^>]*>(.*?)<\/w:t>/g,
    ))
      assert.equal(
        looks.includes('<w:rtl/>'),
        !/[A-Za-z]/.test(text) && !/^[\d ]*$/.test(text),
        `${looks} ${text}`,
      );
    assert.match(xml, /<w:t [^>]*>Riverside Park<\/w:t>/);
    // Word turns the side of a paragraph round that runs from the right.
    assert.doesNotMatch(xml, /<w:bidi\/>(?:(?!<\/w:pPr>).)*<w:jc /);
  }
  const mixed = await partOf(
    await madeFile({ kind: 'docx', markdown: 'We meet at גן הורדים, 14:00, by the gate.' }),
    'word/document.xml',
  );
  assert.doesNotMatch(mixed, /<w:bidi\/>/);
  assert.match(mixed, /<w:rtl\/><\/w:rPr><w:t [^>]*>גן הורדים<\/w:t>/);
});
test('right.pdf: such a text is refused for a PDF with the way that there is', async () => {
  for (const markdown of [HEBREW, ARABIC, 'A name: גן'])
    await refuses(madeFile({ kind: 'pdf', markdown }), /made as a Word file/);
});
test('right.deck: a line and a table of such a text stand on the right side', async () => {
  const deck = await deckOf(
    { title: 'הצעה', bullets: ['שלום', 'Tea'] },
    {
      title: 'A',
      table: [
        ['עבודה', 'מחיר'],
        ['שתילה', '240'],
      ],
    },
  );
  keepToLookAt('hebrew.pptx', deck);
  const xml = await partOf(deck, 'ppt/slides/slide1.xml');
  assert.equal(xml.match(/<a:pPr algn="r" rtl="1">/g)?.length ?? 0, 2);
  assert.match(await partOf(deck, 'ppt/slides/slide2.xml'), /<a:tblPr firstRow="1" rtl="1"\/>/);
});

test('unseen: signs that say where a word may break are left out of every new file', async () => {
  const markdown = 'Ge\u00admein\u200bde\u2060garten\ufeff\n\n`co\u00adde`';
  for (const kind of ['docx', 'pdf'] as const) {
    const read = await textIn(await madeFile({ kind, markdown }));
    assert.match(read, /Gemeindegarten[^]*code/);
  }
  assert.equal(textOf(piecesOf('a\u00adb')), 'ab');
  await madeFile({ kind: 'pdf', markdown: 'a\u200db \u200ec\u200f' });
});
