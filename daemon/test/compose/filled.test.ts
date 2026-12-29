import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { rgb } from '@cantoo/pdf-lib';
import type { DocumentCard, Json, JsonObject } from '@xinu/proto';
import { library, loaded } from '../../src/documents/pdf/library.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Called } from '../../src/tools/types.ts';
import { madeFile, madeForm } from '../documents/support/made.ts';
import { partsOf, withPart } from '../documents/support/signed-office.ts';
import { signedForm, signer } from '../documents/support/signed.ts';
import { textPdf } from '../file-jobs/support/pdfs.ts';
import { refusedWith, said, words } from '../support/core-tools.ts';
import type { AtWork } from '../support/engine-start.ts';
import { type DocLab, FIELDS, cell, docLab, found } from './support/lab.ts';

const LAW = 'The law of the place applies. This limit is 10% of the fee.';
const OFFER = `# Offer\n\nDear {{Client name}},\n\nthe work costs {{fee}} and begins on {{start}}.\n\n${LAW}`;
const template = (): Promise<Buffer> => madeFile({ kind: 'docx', markdown: OFFER });
const VALUES: Json = [
  { name: 'client_name', source: cell('firm') },
  { name: 'fee', source: cell('fee') },
  { name: 'start', source: cell('start') },
];
const cardsOf = (x: DocLab): DocumentCard[] =>
  x.p.cards('document').map((c) => c.body as unknown as DocumentCard);
const own = (field: string, quote: string): JsonObject => ({
  name: field,
  source: { ownerWords: { quote } },
});

/** The offer on the Word template of the owner, filled from the tracker. */
async function offer(x: DocLab, w: AtWork): Promise<{ docId: string; begun: JsonObject; first: Called }> {
  x.row(w.run.space);
  await x.placed(w, 'Offer template.docx', await template());
  const begun = said(
    await x.doc(w, 'start', { kind: 'letter', title: 'Offer', file: 'Offer template.docx' }),
  );
  const docId = begun['docId'] as string;
  const first = await x.doc(w, 'write', { docId, base: 0, fields: VALUES });
  return { docId, begun, first };
}
async function given(x: DocLab, w: AtWork, docId: string, to: string, n = 1): Promise<Buffer> {
  await x.doc(w, 'render', { docId, version: n });
  const done = await x.doc(w, 'deliver', { docId, version: n, to });
  assert.notEqual(done.isError, true, words(done));
  return readFileSync(x.ws(w, to.replace(/(\.\w+)$/, ` v${n}$1`)));
}

describe('word.fill_bytes', () => {
  it('the marks are filled from their sources, and every other part of the template is the same byte for byte', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const { docId, begun, first } = await offer(x, w);
    assert.deepEqual(
      (begun['fields'] as JsonObject[]).map((f) => [f['field'], f['at']]),
      [
        ['client_name', 'Client name'],
        ['fee', 'fee'],
        ['start', 'start'],
      ],
    );
    assert.deepEqual([said(first)['finished'], found(first)], [true, []], words(first));
    const bytes = await given(x, w, docId, 'Offer.docx');
    const [old, next] = [partsOf(await template()), partsOf(bytes)];
    assert.deepEqual([...next.keys()], [...old.keys()]);
    const changed = [...next].filter(([name, text]) => old.get(name) !== text).map(([name]) => name);
    assert.deepEqual(changed, ['word/document.xml']);
    const text = next.get('word/document.xml') ?? '';
    for (const value of ['Heron Works', '4800.00 EUR', '1 February 2027', LAW])
      assert.ok(text.includes(value), value);
    assert.doesNotMatch(text, /\{\{/);
    const [card] = cardsOf(x);
    assert.deepEqual([card?.format, card?.finished], ['docx', true]);
    assert.match(card?.note ?? '', /not looked at/);
  });
  it('a mark that is left over makes it a draft, one value is changed alone, and a file without marks is refused', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork({ words: 'The fee is 5200 EUR' });
    const { docId } = await offer(x, w);
    const { docId: other } = said(
      await x.doc(w, 'start', { kind: 'letter', title: 'Offer', file: 'Offer template.docx' }),
    ) as { docId: string };
    const part = await x.doc(w, 'write', {
      docId: other,
      base: 0,
      fields: [{ name: 'fee', source: cell('fee') }],
    });
    assert.deepEqual(
      [said(part)['finished'], found(part)],
      [false, ['placeholder_left', 'placeholder_left']],
    );
    await x.doc(w, 'render', { docId: other, version: 1 });
    const draft = await x.doc(w, 'deliver', { docId: other, version: 1, to: 'a.docx' });
    assert.match(words(draft), /"draft":true.*placeholder_left/s);

    const source = { ownerWords: { quote: '5200 EUR' } };
    const two = said(await x.doc(w, 'set_field', { docId, base: 1, field: 'fee', source }));
    assert.deepEqual([two['finished'], two['changed']], [true, ['fee']]);
    const tree = [{ id: 'a', t: 'para', text: ['x'] }];
    refusedWith(await x.doc(w, 'write', { docId, base: 2, tree }), 'invalid_argument', /no tree/);
    refusedWith(
      await x.doc(w, 'write', { docId, base: 2, fields: [own('sum', '5200 EUR')] }),
      'invalid_argument',
      /no field sum/,
    );
    await x.placed(w, 'plain.docx', await madeFile({ kind: 'docx', markdown: 'No mark at all' }));
    const plain = await x.doc(w, 'start', { kind: 'letter', title: 'Offer', file: 'plain.docx' });
    refusedWith(plain, 'invalid_argument', /has no marks/);
  });
  it('a template that loads a part from outside is refused with the part named', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const rels = 'word/_rels/document.xml.rels';
    const bytes = await template();
    const way =
      '<Relationship Id="far" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://pictures.example/logo.png" TargetMode="External"/>';
    const has = partsOf(bytes).get(rels) ?? assert.fail('no relations');
    const loading = withPart(bytes, rels, has.replace('</Relationships>', `${way}</Relationships>`));
    await x.placed(w, 'far.docx', loading);
    const c = await x.doc(w, 'start', { kind: 'letter', title: 'Offer', file: 'far.docx' });
    refusedWith(
      c,
      'invalid_argument',
      /loads parts from outside.*a picture from https:\/\/pictures\.example/,
    );
    assert.deepEqual(x.rows('SELECT id FROM documents'), []);
  });
});

describe('form.filled', () => {
  it('each field has its source and reads back, a box takes yes or no, and what is empty is told', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork({ words: 'I am Anna Muster, member: yes. The size is large' });
    await x.placed(w, 'plot.pdf', await madeForm());
    refusedWith(
      await x.doc(w, 'start', { kind: 'form', title: 'Plot' }),
      'invalid_argument',
      /Give it as file/,
    );
    refusedWith(
      await x.doc(w, 'start', { kind: 'letter', title: 'Plot', file: 'plot.pdf' }),
      'invalid_argument',
      /with the kind form/,
    );
    const { docId } = said(await x.doc(w, 'start', { kind: 'form', title: 'Plot', file: 'plot.pdf' })) as {
      docId: string;
    };
    const fields = [own('name', 'Anna Muster'), own('member', 'yes'), own('size', 'large')];
    const one = await x.doc(w, 'write', { docId, base: 0, fields });
    assert.deepEqual([said(one)['finished'], said(one)['empty']], [true, ['remarks', 'town']], words(one));
    const values = await valuesIn(await given(x, w, docId, 'Plot.pdf'));
    assert.deepEqual(
      ['name', 'member', 'size', 'town'].map((f) => values.get(f)),
      ['Anna Muster', 'yes', 'large', 'Graz'],
    );
    const odd = await x.doc(w, 'write', { docId, base: 1, fields: [own('member', 'Anna Muster')] });
    refusedWith(odd, 'invalid_argument', /yes or no/);
  });
  it('no operation offers or writes a field for a signature', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork({ words: 'I am Anna Muster' });
    await x.placed(w, 'lease.pdf', await signedForm(signer(t), { as: 'person' }));
    const begun = await x.doc(w, 'start', { kind: 'form', title: 'Lease', file: 'lease.pdf' });
    assert.notEqual(begun.isError, true, words(begun));
    const offered = (said(begun)['fields'] as { at: string }[]).map((f) => f.at);
    assert.deepEqual(
      offered.filter((f) => /sign/i.test(f)),
      [],
      words(begun),
    );
  });
});

describe('deck.made', () => {
  const tree = (more: Json[] = []): Json => [
    { id: 'one', t: 'heading', level: 1, text: ['The plan for ', { field: 'client' }] },
    {
      id: 'points',
      t: 'list',
      ordered: false,
      items: [['We begin on ', { field: 'start_date' }], ['Two rooms are free']],
    },
    { id: 'say', t: 'para', text: ['Thank them first.'] },
    { id: 'two', t: 'heading', level: 1, text: ['Costs'] },
    { id: 'sums', t: 'table', head: [['What'], ['Amount']], rows: [[['Fee'], [{ field: 'fee' }]]] },
    ...more,
  ];
  it('a heading begins a slide, each value has its source, and a figure without one stops it', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    x.row(w.run.space);
    const { docId } = said(await x.doc(w, 'start', { kind: 'deck', title: 'Plan' })) as { docId: string };
    const fields = (FIELDS as JsonObject[]).filter((f) => f['name'] !== 'end_date');
    const one = await x.doc(w, 'write', { docId, base: 0, tree: tree(), fields });
    assert.deepEqual([said(one)['finished'], said(one)['pages'], found(one)], [true, 2, []], words(one));
    const text = [...partsOf(await given(x, w, docId, 'Plan.pptx')).values()].join('\n');
    for (const value of ['Heron Works', '1 February 2027', '4800.00 EUR', 'Thank them first.'])
      assert.ok(text.includes(value), value);
    assert.equal(cardsOf(x)[0]?.format, 'pptx');

    const more = [{ id: 'extra', t: 'list', ordered: false, items: [['It pays back in 14 months']] }];
    const two = await x.doc(w, 'write', { docId, base: 1, tree: tree(more) });
    assert.deepEqual([said(two)['finished'], found(two)], [false, ['unsourced_figure']]);
    const early = [{ id: 'a', t: 'para', text: ['Too early'] }];
    const { docId: other } = said(await x.doc(w, 'start', { kind: 'deck', title: 'Plan' })) as {
      docId: string;
    };
    refusedWith(
      await x.doc(w, 'write', { docId: other, base: 0, tree: early }),
      'invalid_argument',
      /before the first/,
    );
  });
});

describe('returned.no_effect', () => {
  /** The contract of the lab with a stamp in its box, or with something else changed. */
  async function back(bytes: Buffer, what: 'signed' | 'and a sum'): Promise<Buffer> {
    const pdf = await loaded(await library(), bytes, false);
    const page = pdf.getPage(1);
    // The box to sign is the last thing on the second page of the contract.
    page.drawSvgPath('M 0 0 C 20 -30 30 20 50 -10 S 80 20 110 -5', { x: 90, y: 605, borderWidth: 1.5 });
    if (what === 'and a sum') {
      page.drawRectangle({ x: 440, y: 703, width: 87, height: 18, color: rgb(1, 1, 1) });
      page.drawText('9800.00 EUR', { x: 460, y: 709, size: 9.5 });
    }
    return Buffer.from(await pdf.save());
  }
  it('a signed copy is kept as the owner’s version, one card says that nothing else changed, and nothing happens', async (t) => {
    const x = await docLab(t);
    const w = await x.p.atWork();
    const docId = await x.contract(w);
    await x.placed(w, 'early.pdf', await textPdf(['x']));
    refusedWith(
      await x.doc(w, 'returned', { docId, path: 'early.pdf' }),
      'invalid_argument',
      /given out yet/,
    );
    const bytes = await given(x, w, docId, 'Agreement.pdf');
    const before = x.rows("SELECT id FROM actions WHERE operation <> 'returned'").length;
    const signed = await back(bytes, 'signed');
    await x.placed(w, 'signed.pdf', signed);
    const c = await x.doc(w, 'returned', { docId, path: 'signed.pdf' });
    assert.deepEqual([said(c)['nothingElseChanged'], said(c)['findings']], [true, []], words(c));
    const card = cardsOf(x).at(-1);
    assert.deepEqual([card?.comparedWith, card?.finished, card?.note], [1, true, 'Nothing else changed.']);
    assert.doesNotMatch(JSON.stringify(card), /valid|signed by|accepted/i);
    assert.deepEqual(x.rows('SELECT n, parent, made_by, sha256 FROM doc_versions ORDER BY n').at(-1), {
      n: 2,
      parent: 1,
      made_by: 'owner',
      sha256: sha256(signed),
    });
    assert.deepEqual(x.rows('SELECT state FROM documents'), [{ state: 'delivered' }]);
    assert.equal(x.rows("SELECT id FROM actions WHERE operation <> 'returned'").length, before);

    await x.doc(w, 'returned', { docId, path: 'signed.pdf' });
    assert.equal(cardsOf(x).length, 2, 'the same file has one card');
    refusedWith(
      await x.doc(w, 'deliver', { docId, version: 2, to: 'b.pdf' }),
      'invalid_argument',
      /gave back/,
    );
    refusedWith(await x.doc(w, 'restore', { docId, version: 2 }), 'invalid_argument', /gave back/);

    await x.placed(w, 'other.pdf', await back(bytes, 'and a sum'));
    const other = await x.doc(w, 'returned', { docId, path: 'other.pdf' });
    assert.equal(said(other)['nothingElseChanged'], false, words(other));
    const last = cardsOf(x).at(-1);
    assert.deepEqual([last?.finished, last?.note], [false, undefined]);
    assert.match(last?.findings.map((f) => f.detail).join() ?? '', /9800\.00 EUR/);
  });
});
