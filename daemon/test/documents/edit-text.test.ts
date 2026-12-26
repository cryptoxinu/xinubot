import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TextChange } from '../../src/documents/edits.ts';
import { DocFault } from '../../src/documents/limits.ts';
import { Package } from '../../src/documents/package.ts';
import { open } from '../../src/documents/parse.ts';
import { type PatchedText, patchText } from '../../src/documents/patch/text.ts';
import type { Doc } from '../../src/documents/text.ts';
import { verifyText } from '../../src/documents/verify-text.ts';
import { packageSide } from '../../src/documents/verify.ts';
import { makeDeck, makeWord, para, run, table } from '../fixtures/workbooks/docs.ts';
import { writeZip } from '../fixtures/workbooks/zip.ts';
import { TODAY, readFile } from './support/books.ts';

const docOf = async (bytes: Buffer): Promise<Doc> => {
  const opened = await open(bytes, 'a.docx', { today: TODAY });
  return 'doc' in opened ? opened.doc : assert.fail('it is a text');
};
/** Changes a file and has the change checked. Gives the file with what was told of it. */
async function change(
  old: Buffer,
  asked: TextChange,
  o: { isUntracked?: boolean; spoil?: (b: Buffer) => Promise<Buffer> } = {},
): Promise<PatchedText> {
  const made = patchText(old, asked, { isUntracked: o.isUntracked === true });
  const bytes = o.spoil === undefined ? made.bytes : await o.spoil(made.bytes);
  await verifyText({
    ...{ old: await docOf(old), next: await docOf(bytes), change: asked, manifest: made.manifest },
    sides: { old: packageSide(await Package.open(old)), next: packageSide(await Package.open(bytes)) },
  });
  return made;
}
const textOf = async (bytes: Buffer): Promise<string> => (await readFile(bytes, { part: 'text' })).text ?? '';
const partOf = async (bytes: Buffer, name: string): Promise<string> =>
  Buffer.concat(await Array.fromAsync((await Package.open(bytes)).stream(name))).toString('utf8');
const refused = (work: Promise<unknown>, words: RegExp, code: string): Promise<void> =>
  assert.rejects(work, (e) => {
    assert.ok(e instanceof DocFault, String(e));
    assert.match(e.message, words);
    assert.equal(e.code, code, e.message);
    return true;
  });

const TRACKED = `<w:ins w:id="1" w:author="Ada">${run('new words')}</w:ins><w:del w:id="2" w:author="Ada"><w:r><w:delText>old words</w:delText></w:r></w:del>`;
const LETTER = makeWord({
  body: [
    para('The offer', 'Titel'),
    `<w:p>${run('The price is ')}<w:commentRangeStart w:id="0"/>${run('12', '<w:b/>')}${run('00', '<w:i/>')}${run(' euro')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>${run(' &amp;'.replace('&amp;', '&') + ' more')}</w:p>`,
    `<w:p>${run('We agreed on ')}${TRACKED}${run(' in May')}</w:p>`,
    table([
      ['Item', 'Price'],
      ['Lamp', '20'],
      ['Chair', '20'],
    ]),
    para('Greetings from {{ Name }}'),
  ].join(''),
  comments: `<w:comment w:id="0" w:author="Ada"><w:p>${run('Is this still right?')}</w:p></w:comment>`,
  header: para('Draft of March'),
  footnotes: `<w:footnote w:id="1">${para('See the list')}</w:footnote>`,
});

test('docx.replace: a text over three runs, with comments and tracked changes equal and no other byte changed', async () => {
  const made = await change(LETTER, {
    edits: [
      { find: 'price is 1200 euro', replace: 'price is 950 euro' },
      { find: 'Draft of March', replace: 'Draft of April' },
      { find: '20', replace: '25', in: 't1r2' },
      { find: 'the list', replace: 'list <A> & B', in: 'fn1' },
    ],
  });
  const text = await textOf(made.bytes);
  assert.match(text, /The price is 950 euro & more/);
  assert.match(text, /\[t1r2\] \| Lamp \| 25 \|/);
  assert.match(text, /\[t1r3\] \| Chair \| 20 \|/);
  assert.match(text, /\[header1\] Draft of April/);
  assert.match(text, /\[fn1\] See list <A> & B/);
  assert.match(text, /We agreed on \[\+new words\+\]\[-old words-\] in May/);
  const comments = await readFile(made.bytes, { part: 'comments' });
  assert.equal(comments.text, '[p2] Ada: Is this still right?');
  // The new price stands where the old one did, between the marks of the comment about it, and the words around it stay.
  const xml = await partOf(made.bytes, 'word/document.xml');
  assert.match(xml, /The price is <\/w:t><\/w:r><w:commentRangeStart w:id="0"\/>/);
  const about = /<w:commentRangeStart[^>]*>([^]*)<w:commentRangeEnd/.exec(xml)?.[1] ?? '';
  assert.equal(about.replaceAll(/<[^>]*>/g, ''), '950 euro');
  assert.deepEqual(made.notes, [
    'The new words in p2 all look as the first of the old ones did, which had more than one look.',
  ]);
  assert.equal(
    await partOf(made.bytes, 'word/comments.xml'),
    await partOf(LETTER, 'word/comments.xml'),
    'the comments',
  );
  assert.deepEqual(made.diff[0], {
    ...{ sheet: '', ref: 'p2' },
    ...{ before: 'The price is 1200 euro & more', after: 'The price is 950 euro & more' },
  });
  // The same change gives the same bytes.
  assert.ok(
    patchText(LETTER, { edits: [{ find: 'May', replace: 'June' }] }, { isUntracked: false }).bytes.equals(
      patchText(LETTER, { edits: [{ find: 'May', replace: 'June' }] }, { isUntracked: false }).bytes,
    ),
  );
});

test('docx.replace: a line break and a tab in the new text, and a paragraph that is emptied', async () => {
  const made = await change(LETTER, {
    edits: [
      { find: 'The offer', replace: 'The offer\nof\tMay' },
      { find: 'Greetings from {{ Name }}', replace: '' },
    ],
  });
  const text = await textOf(made.bytes);
  assert.match(text, /\[p1\] # The offer\nof\tMay/);
  assert.doesNotMatch(text, /Greetings/);
});

test('docx.replace: what is not clear, not there or not ours to change is refused with a reason', async () => {
  const one = (find: string, more: { in?: string } = {}): TextChange => ({
    edits: [{ find, replace: 'x', ...more }],
  });
  await refused(change(LETTER, one('20')), /stands there 3 times: p2, t1r2, t1r3/, 'invalid_argument');
  await refused(change(LETTER, one('Sofa')), /does not stand in the document/, 'not_found');
  await refused(change(LETTER, one('Lamp', { in: 'p99' })), /no place "p99"/, 'not_found');
  await refused(change(LETTER, one('old words')), /does not stand/, 'not_found');
  await refused(
    change(LETTER, { edits: ['price', 'The price'].map((find) => ({ find, replace: 'x' })) }),
    /overlaps/,
    'invalid_argument',
  );

  const field = (instruction: string, result: string): string =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(result)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const dated = makeWord({ body: `<w:p>${run('On ')}${field('DATE \\@ "d"', '24 December')}</w:p>` });
  await refused(change(dated, one('24')), /works this text out itself/, 'needs_app');
  assert.match(await textOf((await change(dated, one('On'))).bytes), /x 24 December/);
  const typed = makeWord({ body: `<w:p>${field('FORMTEXT', 'your name')}</w:p>` });
  assert.match(await textOf((await change(typed, one('your name'))).bytes), /\] x/);
  const bound = makeWord({
    body: `<w:sdt><w:sdtPr><w:dataBinding w:xpath="/a"/></w:sdtPr><w:sdtContent>${para('Bound')}</w:sdtContent></w:sdt>`,
  });
  await refused(change(bound, one('Bound')), /comes from data in the file/, 'needs_app');
});

const withSettings = (settings: string): Buffer => makeWord({ body: para('One text'), settings });

test('docx.replace: a file that is protected, signed or records its changes stays as it is', async () => {
  const edit: TextChange = { edits: [{ find: 'One', replace: 'Two' }] };
  await refused(
    change(withSettings('<w:documentProtection w:edit="readOnly" w:enforcement="1"/>'), edit),
    /protected/,
    'needs_app',
  );
  const tracked = withSettings('<w:trackRevisions/>');
  await refused(change(tracked, edit), /records its changes/, 'needs_app');
  await change(tracked, edit, { isUntracked: true });
  await change(withSettings('<w:trackRevisions w:val="0"/>'), edit);
  const signed = makeWord({ body: para('One text'), parts: [['_xmlsignatures/sig1.xml', '<a/>']] });
  await refused(change(signed, edit), /signed/, 'conflict');
});

test('docx.replace: a text box that stands twice in the file gets the new text in both', async () => {
  const box = (text: string): string => `<w:txbxContent>${para(text)}</w:txbxContent>`;
  const file = makeWord({
    body: `<w:p><w:r><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="wps">${box('Call us')}</mc:Choice><mc:Fallback>${box('Call us')}</mc:Fallback></mc:AlternateContent></w:r></w:p>${para('End')}`,
  });
  const made = await change(file, { edits: [{ find: 'Call', replace: 'Write to' }] });
  assert.equal((await partOf(made.bytes, 'word/document.xml')).match(/Write to us/g)?.length, 2);
});

test('docx.fill: every mark gets its value, and those that were not found are named', async () => {
  const file = makeWord({
    body: [
      `<w:p>${run('Dear {{')}${run('first', '<w:b/>')}${run('_name}}, on {{day}}')}</w:p>`,
      table([['{{day}}', '{{ Sum }}']]),
      para('{{open}}'),
    ].join(''),
  });
  const made = await change(file, {
    fill: { First_Name: 'Ada {{day}}', day: '1 May', sum: '5 & 6', other: 'x' },
  });
  const text = await textOf(made.bytes);
  // A value that looks like a mark stays what it is.
  assert.match(text, /\[p1\] Dear Ada \{\{day\}\}, on 1 May/);
  assert.match(text, /\| 1 May \| 5 & 6 \|/);
  assert.deepEqual([made.notFound, made.left], [['other'], ['open']]);
  await refused(change(file, { fill: { nothing: 'x' } }), /It has: first_name, day, Sum, open/, 'not_found');
});

test('docx.fill: two names that are one take one value, and two values are sent back', async () => {
  const file = makeWord({ body: para('Employee {{ID}}') + para('Order {{id}}') });
  for (const fill of [
    { ID: 'A17', id: 'P42' },
    { id: 'P42', ID: 'A17' },
  ])
    await refused(change(file, { fill }), /is given twice with different values/, 'invalid_argument');
  const made = await change(file, { fill: { ID: 'A17', id: 'A17' } });
  assert.match(await textOf(made.bytes), /Employee A17[^]*Order A17/);
});

test('docx.replace: a table of contents and a sum that go stale are named', async () => {
  const contents = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>TOC \\o "1-3"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('Terms 1')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
  const file = makeWord({ body: contents + para('The terms', 'berschrift1') + para('Words') });
  const told = async (find: string): Promise<string[]> =>
    (await change(file, { edits: [{ find, replace: 'x' }] })).notUpdated;
  assert.deepEqual(await told('The terms'), ['the table of contents']);
  assert.deepEqual(await told('Words'), []);
});

test('docx.replace: a slide and its notes', async () => {
  const deck = makeDeck([
    { title: 'Plan', lines: ['Grow by 5 %'], notes: 'Say it slowly' },
    { title: 'Plan', rows: [['2024', '7']] },
  ]);
  const made = await change(deck, {
    edits: [
      { find: '5 %', replace: '6 %' },
      { find: 'slowly', replace: 'twice' },
      { find: 'Plan', replace: 'Numbers', in: 'slide 2' },
    ],
  });
  const text = await textOf(made.bytes);
  assert.match(text, /\[slide 1\] Plan\nGrow by 6 %\nNotes: Say it twice/);
  assert.match(text, /\[slide 2\] Numbers\n\| 2024 \| 7 \|/);
});

test('docx.replace: a writer that does more than it says is caught', async () => {
  const spoil =
    (part: string, from: string, to: string) =>
    async (bytes: Buffer): Promise<Buffer> => {
      const p = await Package.open(bytes);
      const parts: [string, Buffer][] = [];
      for (const name of p.names) {
        const data = Buffer.concat(await Array.fromAsync(p.stream(name)));
        parts.push([name, name === part ? Buffer.from(data.toString().replace(from, to)) : data]);
      }
      return writeZip(parts);
    };
  const edit = (replace: string): TextChange => ({ edits: [{ find: 'The offer', replace }] });
  for (const [part, from, to, words, replace] of [
    ['word/document.xml', 'Chair', 'Choir', /document\.xml differs/, 'An offer'],
    ['word/comments.xml', 'still', 'stall', /comments\.xml differs/, 'An offer'],
    ['word/document.xml', 'An offer', 'No offer', /does not read back/, 'An offer'],
    ['word/document.xml', 'Some price', '<a/>price!', /that is no text/, 'Some price'],
  ] as const)
    await refused(change(LETTER, edit(replace), { spoil: spoil(part, from, to) }), words, 'tool_failed');
});

test('docx.edge: a text over the edge of a recorded change or of hidden text is refused in words that help', async () => {
  for (const [body, find] of [
    [`<w:p>${run('We agreed on ')}${TRACKED}${run(' in May')}</w:p>`, 'new words in May'],
    [
      `<w:p>${run('Due ')}<w:del w:id="2" w:author="Ada"><w:r><w:delText>late </w:delText></w:r></w:del>${run('in May')}</w:p>`,
      'Due in May',
    ],
    [`<w:p>${run('Due ')}${run('now ', '<w:vanish/>')}${run('in May')}</w:p>`, 'Due now'],
  ] as const)
    await refused(
      change(makeWord({ body }), { edits: [{ find, replace: 'x' }] }),
      /p1 goes over the edge of a change that the document records/,
      'invalid_argument',
    );
});

test('docx.told: a link keeps its target and a locked field was locked by somebody, and both are said', async () => {
  const link = (inner: string): string => `<w:hyperlink w:anchor="a">${inner}</w:hyperlink>`;
  const field = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  const old = makeWord({
    body: [
      `<w:p>${run('See ')}${link(run('our page'))}${run(' for more')}</w:p>`,
      `<w:p>${field('begin')}<w:r><w:instrText> HYPERLINK "https://example.org" </w:instrText></w:r>${field('separate')}${run('the garden')}${field('end')}${run(' is open')}</w:p>`,
      `<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${para('Fixed words')}</w:sdtContent></w:sdt>`,
      para('Free words'),
    ].join(''),
  });
  const notes = async (find: string): Promise<string[]> =>
    (await change(old, { edits: [{ find, replace: 'x' }] })).notes;
  assert.match((await notes('our page')).join(), /^The text in p1 is a link\. Only its words are new/);
  assert.match((await notes('the garden')).join(), /^The text in p2 is a link/);
  assert.match((await notes('Fixed')).join(), /^The text in p3 stands in a field that its author has locked/);
  for (const free of ['for more', 'is open', 'Free']) assert.deepEqual(await notes(free), []);
});

/** The texts of a paragraph with the looks of their runs, without the empty ones. */
const runsIn = (xml: string): [looks: string, text: string][] =>
  [...xml.matchAll(/<w:r>(?:<w:rPr>([^]*?)<\/w:rPr>)?<w:t[^>]*>([^<]*)<\/w:t><\/w:r>/g)].flatMap(
    ([, looks = '', text = '']) => (text === '' ? [] : [[looks, text]]),
  );
const edited = async (
  body: string,
  find: string,
  replace: string,
): Promise<{ xml: string; notes: string[] }> => {
  const { bytes, notes } = await change(makeWord({ body }), { edits: [{ find, replace }] });
  return { xml: await partOf(bytes, 'word/document.xml'), notes };
};
test('docx.looks: only the words that are new are written, and each of the others keeps its looks', async (t) => {
  const BOLD = '<w:b/>';
  const rent = `<w:p>${run('The rent is ')}${run('500 EUR', BOLD)}${run(' a month')}</w:p>`;
  const first = `<w:p>${run('Rent', BOLD)}${run(' is due on 1 May')}</w:p>`;
  const cases: [body: string, find: string, replace: string, runs: [string, string][]][] = [
    [
      ...([rent, 'The rent is 500 EUR a month', 'The rent is 600 EUR a month'] as const),
      [
        ['', 'The rent is '],
        [BOLD, '600 EUR'],
        ['', ' a month'],
      ],
    ],
    [
      ...([first, 'Rent is due on 1 May', 'Rent is due on 1 June'] as const),
      [
        [BOLD, 'Rent'],
        ['', ' is due on 1 June'],
      ],
    ],
    // Words that are only added, or only taken away.
    [
      ...([rent, 'is 500', 'is now 500'] as const),
      [
        ['', 'The rent is now '],
        [BOLD, '500 EUR'],
        ['', ' a month'],
      ],
    ],
    [
      ...([rent, '500 EUR a month', '500 EUR'] as const),
      [
        ['', 'The rent is '],
        [BOLD, '500 EUR'],
      ],
    ],
    // A figure is one word, so no part of it is left.
    [
      ...([`<w:p>${run('Pay ')}${run('1,200.50', BOLD)}</w:p>`, 'Pay 1,200.50', 'Pay 1,250.50'] as const),
      [
        ['', 'Pay '],
        [BOLD, '1,250.50'],
      ],
    ],
  ];
  for (const [body, find, replace, runs] of cases)
    await t.test(`${find} becomes ${replace}`, async () => {
      const { xml, notes } = await edited(body, find, replace);
      assert.deepEqual(runsIn(xml), runs);
      assert.deepEqual(notes, []);
    });
});
test('docx.looks: new words over several looks are written and told, and what is only a mark of the program is none', async () => {
  const both = (a: string, b: string): string =>
    `<w:p>${run('Pay ')}${run('ten', a)}${run(' euro', b)}</w:p>`;
  const { xml, notes } = await edited(both('<w:b/>', '<w:i/>'), 'Pay ten euro', 'Pay nothing');
  assert.deepEqual(runsIn(xml), [
    ['', 'Pay '],
    ['<w:b/>', 'nothing'],
  ]);
  assert.match(notes.join(), /p1 all look as the first of the old ones did/);
  const plain = await edited(both('<w:lang w:val="de"/>', '<w:noProof/>'), 'ten euro', 'nothing');
  assert.deepEqual(plain.notes, []);
});
test('docx.link: the words of a link are its new words, and a change over its edge is sent back', async () => {
  const link = `<w:p>${run('Read ')}<w:hyperlink w:anchor="a">${run('terms')}</w:hyperlink>${run(' today')}</w:p>`;
  const inLink = (xml: string): string =>
    (/<w:hyperlink[^>]*>([^]*?)<\/w:hyperlink>/.exec(xml)?.[1] ?? '').replaceAll(/<[^>]*>/g, '');
  const near = await edited(link, 'Read terms today', 'Read policy today');
  assert.equal(inLink(near.xml), 'policy');
  assert.match(near.notes.join(), /p1 is a link\. Only its words are new/);
  assert.equal(inLink((await edited(link, 'terms', 'policy')).xml), 'policy');
  const beside = await edited(link, 'Read terms', 'See terms');
  assert.equal(inLink(beside.xml), 'terms');
  assert.deepEqual(beside.notes, []);
  await refused(
    edited(link, 'Read terms today', 'See policy today'),
    /goes over the edge of a link\. Give a smaller piece/,
    'invalid_argument',
  );
});
test('docx.link: a link that is written as a simple field is one as well', async () => {
  const simple = (instruction: string): string =>
    `<w:p>${run('Read ')}<w:fldSimple w:instr=" ${instruction} ">${run('terms')}</w:fldSimple>${run(' today')}</w:p>`;
  const link = simple('HYPERLINK &quot;https://example.org&quot;');
  assert.match((await edited(link, 'terms', 'policy')).notes.join(), /p1 is a link\. Only its words are new/);
  assert.deepEqual((await edited(link, 'today', 'now')).notes, []);
  await refused(
    edited(link, 'Read terms today', 'See policy today'),
    /goes over the edge of a link/,
    'invalid_argument',
  );
  await refused(edited(simple('AUTHOR'), 'terms', 'policy'), /a field/, 'needs_app');
});
test('docx.comment: a change over the edge of what a comment is about is sent back', async () => {
  const change_ = (find: string, replace: string): Promise<unknown> =>
    change(LETTER, { edits: [{ find, replace }] });
  await refused(
    change_('price is 1200', 'cost was 950'),
    /goes over the edge of the words that a comment is about/,
    'invalid_argument',
  );
  await change_('price is', 'cost was');
});
