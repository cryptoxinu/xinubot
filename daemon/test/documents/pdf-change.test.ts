import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFRef, PDFString } from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import { type FieldValues, fillPdf } from '../../src/documents/pdf/change.ts';
import { checkOnlyPages } from '../../src/documents/pdf/compare.ts';
import { pagesOf } from '../../src/documents/pdf/pages.ts';
import { ownersPart, valuesIn } from '../../src/documents/pdf/read.ts';
import { carryOut } from '../../src/documents/work.ts';
import { makePdf } from '../fixtures/workbooks/docs.ts';
import { TODAY, readFile, refuses, tagOf } from './support/books.ts';
import { carried } from './support/hands.ts';
import { madeForm, keepToLookAt } from './support/made.ts';

const filledIn = async (old: Buffer, fields: FieldValues): ReturnType<typeof fillPdf> =>
  fillPdf(old, fields, await ownersPart(old));
/** The change by one step and its check by the other one, as two processes do it. */
async function filled(old: Buffer, fields: FieldValues): Promise<Buffer> {
  const change = { op: 'fill', fields } as const;
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const { made, stated } = await carryOut(
    { files: { input: given }, today: TODAY, work: { is: 'write', change } },
    () => old,
  );
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut(
    { files: { input: given, next: given }, today: TODAY, work: { is: 'check', change }, stated },
    (name) => (name === 'next' ? made : old),
  );
  return made;
}

/** Such forms have a field and its place on the page in one, and no value where nobody wrote one. */
function inOne(pdf: PDFDocument, name: string): PDFDict {
  const over = pdf.getPage(0).node.Annots() ?? assert.fail('it has fields');
  const { dict, ref } = pdf.getForm().getField(name).acroField;
  const [kid] = dict.lookup(PDFName.of('Kids'), PDFArray).asArray();
  for (const [key, x] of pdf.context.lookup(kid, PDFDict).entries())
    if (key !== PDFName.of('Parent')) dict.set(key, x);
  over.set(over.indexOf(kid ?? assert.fail(name)) ?? assert.fail(name), ref);
  for (const key of ['Kids', 'V']) dict.delete(PDFName.of(key));
  return dict;
}
/** Describes the form a second time, in the older way. */
function addOlder(pdf: PDFDocument, data: string): void {
  const all = `<xfa:datasets xmlns:xfa="x"><xfa:data>${data}</xfa:data></xfa:datasets>`;
  const older = [PDFString.of('datasets'), pdf.context.register(pdf.context.flateStream(all))];
  pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj(older));
}

describe('pdf.fill', () => {
  it('fields are filled behind the old file, whose bytes all stay, and read back', async () => {
    const old = await madeForm();
    const next = await filled(old, {
      name: 'Ana Moreau',
      remarks: 'near the water\nif there is one',
      member: true,
      size: 'large',
    });
    keepToLookAt('form.pdf', next);
    assert.ok(next.subarray(0, old.length).equals(old));
    assert.deepEqual(Object.fromEntries(await valuesIn(next)), {
      ...{
        name: 'Ana Moreau',
        remarks: 'near the water\nif there is one',
        member: 'yes',
        size: 'large',
        town: 'Graz',
      },
    });
    const { fields } = await filledIn(next, { town: 'Linz' });
    assert.deepEqual(fields, [{ name: 'town', before: 'Graz', after: 'Linz' }]);
  });
  it('a choice of one and a list are set, and all else of them stays', async () => {
    const old = await madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      const [way, days] = [form.createRadioGroup('way'), form.createOptionList('days')];
      way.addOptionToPage('by post', page, { x: 50, y: 400, width: 14, height: 14 });
      way.addOptionToPage('by hand', page, { x: 90, y: 400, width: 14, height: 14 });
      way.select('by hand');
      days.setOptions(['Monday', 'Friday']);
      days.addToPage(page, { x: 200, y: 380, width: 100, height: 40 });
      form.updateFieldAppearances();
    });
    const now = await valuesIn(await filled(old, { way: 'by post', days: 'Friday' }));
    assert.deepEqual([now.get('days'), now.get('town')], ['Friday', 'Graz']);
    await refuses(filledIn(old, { way: 'by air' }), /"by post", "by hand"/);
  });
  it('a choice is shown with the words beside the place that is on now, and with none where two could be meant', async () => {
    const form = (options: readonly [string, string][]): Promise<Buffer> =>
      madeForm((pdf) => {
        const [page, way] = [pdf.getPage(0), pdf.getForm().createRadioGroup('way')];
        for (const [i, [option, words]] of options.entries()) {
          way.addOptionToPage(option, page, { x: 50 + i * 150, y: 400, width: 14, height: 14 });
          page.drawText(words, { x: 70 + i * 150, y: 403, size: 10 });
        }
        pdf.getForm().updateFieldAppearances();
      });
    const besideOf = async (old: Buffer, way: string): Promise<unknown> => {
      const [field] = (await carried(old, { op: 'fill', fields: { way } })).answer['fields'] as JsonObject[];
      assert.deepEqual([field?.['name'], field?.['after']], ['way', way]);
      return field?.['beside'];
    };
    const old = await form([
      ['no', 'Collect'],
      ['yes', 'Deliver'],
    ]);
    assert.equal(await besideOf(old, 'yes'), 'right: Deliver');
    assert.equal(await besideOf(old, 'no'), 'right: Collect');
    const twice = await form([
      ['yes', 'Collect'],
      ['yes', 'Deliver'],
    ]);
    assert.equal(await besideOf(twice, 'yes'), undefined);
  });
  it('letters beyond those of the western world stand in the field', async () => {
    const next = await filled(await madeForm(), { name: 'Zoë Łukasz Κώστας' });
    keepToLookAt('form-letters.pdf', next);
    assert.equal((await valuesIn(next)).get('name'), 'Zoë Łukasz Κώστας');
  });
  it('a text that is longer than its field is told of', async () => {
    const { notes } = await filledIn(await madeForm(), { remarks: 'word '.repeat(600), name: 'Ana' });
    assert.equal(notes.length, 1);
    assert.match(notes[0] ?? '', /"remarks" is longer/);
  });
  it('a field that is not there, a value that it does not take and a form without fields are refused', async () => {
    const old = await madeForm();
    await refuses(filledIn(old, { nme: 'x' }), /"name", "remarks"/, 'not_found');
    await refuses(filledIn(old, { size: 'huge' }), /"small", "large"/);
    await refuses(filledIn(old, { member: 'yes' }), /true or false/);
    await refuses(filledIn(old, { name: 'דנה כהן' }), /from right to left/, 'needs_app');
    await refuses(filledIn(makePdf([[[50, 700, 'no form']]]), { a: 'b' }), /no form/, 'unsupported');
  });
  it('a field that is empty stays so when the older form goes, whatever its default says', async () => {
    const withOlder = (told: string): Promise<Buffer> =>
      madeForm((pdf) => {
        for (const [name, value] of [
          ['remarks', PDFString.of('See the notes')],
          ['town', PDFString.of('Graz')],
          ['member', PDFName.of('Yes')],
        ] as const) {
          const dict = inOne(pdf, name);
          dict.set(PDFName.of('AS'), PDFName.of('Off'));
          dict.set(PDFName.of('DV'), value);
        }
        addOlder(pdf, `<remarks>${told}</remarks><town>Graz</town>`);
      });
    const next = await filled(await withOlder(''), { name: 'Ana Moreau' });
    const { name, remarks, town, member } = Object.fromEntries(await valuesIn(next));
    assert.deepEqual(
      { name, remarks, town, member },
      // The town is the default and the value of the form as well.
      { name: 'Ana Moreau', remarks: '', town: 'Graz', member: 'no' },
    );
    // What only the older form holds is not lost without a word.
    await refuses(
      filled(await withOlder('by the lake'), { name: 'Ana Moreau' }),
      /"remarks" has changed/,
      'tool_failed',
    );
  });
  it('what a group of fields holds is not the value of an empty field with the name of the group', async () => {
    const withGroups = (own: string): Promise<Buffer> =>
      madeForm((pdf) => {
        const answer = pdf.getForm().createTextField('answer.answer');
        answer.addToPage(pdf.getPage(0), { x: 200, y: 450, width: 250, height: 20 });
        for (const name of ['answer.answer', 'remarks']) inOne(pdf, name);
        addOlder(
          pdf,
          `<answer><answer>${own}</answer><yes>0</yes><no>0</no></answer><remarks><yes>0</yes><no>0</no></remarks>`,
        );
      });
    const old = await withGroups('');
    const values = await valuesIn(old);
    assert.deepEqual([values.get('answer.answer'), values.get('remarks')], ['', '']);
    assert.doesNotMatch(JSON.stringify(await readFile(old, { part: 'text' })), /filled in: 0/);
    const next = await valuesIn(await filled(old, { name: 'Ana Moreau', 'answer.answer': 'both' }));
    assert.deepEqual([next.get('answer.answer'), next.get('remarks')], ['both', '']);
    // What the field itself holds is read without the rest of its group, and is not lost without a word.
    const told = await withGroups('by the lake');
    assert.equal((await valuesIn(told)).get('answer.answer'), 'by the lake');
    await refuses(filled(told, { name: 'Ana Moreau' }), /"answer.answer" has changed/, 'tool_failed');
  });
  it('a form of the old kind (XFA) without any other description is refused', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([]));
    const old = Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    await refuses(filledIn(old, { name: 'x' }), /XFA/, 'unsupported');
  });
});

describe('pdf.pages', () => {
  it('pages of one file, in the order asked, and those of a second one behind them', async () => {
    const a = makePdf([[[50, 700, 'one']], [[50, 700, 'two']], [[50, 700, 'three']]]);
    const b = makePdf([[[50, 700, 'last']]]);
    const { bytes } = await pagesOf(a, { keep: '3, 1', add: '1' }, b);
    const read = JSON.stringify(await readFile(bytes, { part: 'text' }));
    assert.match(read, /three[^]*one[^]*last/);
    assert.doesNotMatch(read, /two/);
    await refuses(pagesOf(a, { keep: '2-9' }), /has 3/, 'not_found');
  });

  it('a field comes along as it was written: below a field of its own, or as one with its place', async () => {
    const pdf = await PDFDocument.load(await madeForm(), { updateMetadata: false });
    const key = (name: string): PDFName => PDFName.of(name);
    const placesOf = (of: PDFDocument): PDFDict[] =>
      (of.getPage(0).node.Annots()?.asArray() ?? []).map((ref) => of.context.lookup(ref, PDFDict));
    const [one] = placesOf(pdf).filter((d) => d.lookup(key('Parent'), PDFDict).has(key('T')));
    const above = one?.lookup(key('Parent'), PDFDict) ?? assert.fail('the form has no field');
    for (const [name, value] of above.entries()) if (String(name) !== '/Kids') one?.set(name, value);
    one?.delete(key('Parent'));
    const old = Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
    const { bytes } = await pagesOf(old, { keep: '1' });
    const next = await PDFDocument.load(bytes, { updateMetadata: false });
    const [was, now] = [placesOf(await PDFDocument.load(old)), placesOf(next)];
    assert.ok(was.length > 1 && now.length === was.length);
    for (const [i, place] of now.entries()) {
      const before = was[i] ?? assert.fail();
      const field = place.lookupMaybe(key('Parent'), PDFDict);
      const wasBelow = before.lookupMaybe(key('Parent'), PDFDict);
      assert.equal(field === undefined, wasBelow === undefined, `place ${i + 1}`);
      assert.equal(place.has(key('FT')), before.has(key('FT')), `place ${i + 1}`);
      if (field === undefined || wasBelow === undefined) continue;
      assert.equal(field.lookup(key('Kids'), PDFArray).size(), 1, 'it leads to no other place');
      for (const name of ['FT', 'V', 'DA'])
        assert.equal(
          String(field.get(key(name))),
          String(wasBelow.get(key(name))),
          `${name} of place ${i + 1}`,
        );
    }
  });
  it('what starts a program, a script or a form stays behind, and links and jumps go on working', async () => {
    const pdf = await PDFDocument.load(
      makePdf([[[50, 700, 'one']], [[50, 700, 'two']], [[50, 700, 'secret three']]]),
    );
    const [one, two, three] = pdf.getPages();
    assert.ok(one !== undefined && two !== undefined && three !== undefined);
    const { context } = pdf;
    const script = { S: 'JavaScript', JS: PDFString.of('app.alert(1)') };
    const link = (d: PDFDict): PDFRef => {
      for (const [name, value] of Object.entries({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9] }))
        d.set(PDFName.of(name), context.obj(value));
      d.set(PDFName.of('P'), one.ref);
      return context.register(d);
    };
    one.node.set(PDFName.of('AA'), context.obj({ O: script }));
    one.node.set(
      PDFName.of('Annots'),
      context.obj([
        link(context.obj({ A: { S: 'Launch', F: PDFString.of('calc.exe') } })),
        link(
          context.obj({ A: { S: 'SubmitForm', F: { FS: 'URL', F: PDFString.of('https://example.org/x') } } }),
        ),
        link(context.obj({ A: script })),
        link(context.obj({ A: { S: 'GoToR', F: PDFString.of('other.pdf'), D: [0, 'Fit'] } })),
        link(context.obj({ A: { S: 'URI', URI: PDFString.of('file:///etc/hosts') } })),
        link(context.obj({ A: { S: 'URI', URI: PDFString.of('https://example.org/garden'), Next: script } })),
        link(context.obj({ A: { S: 'Named', N: 'NextPage' }, AA: { E: script } })),
        link(context.obj({ A: { S: 'GoTo', D: [two.ref, 'XYZ', 0, 700, null] } })),
        link(context.obj({ Dest: [three.ref, 'Fit'] })),
        link(context.obj({ Dest: PDFString.of('second') })),
        context.register(
          context.obj({ Type: 'Annot', Subtype: 'Screen', Rect: [0, 0, 9, 9], A: { S: 'Rendition' } }),
        ),
      ]),
    );
    pdf.catalog.set(
      PDFName.of('Names'),
      context.obj({ Dests: { Kids: [{ Names: [PDFString.of('second'), { D: [two.ref, 'Fit'] }] }] } }),
    );
    const old = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const { bytes, notes } = await pagesOf(old, { keep: '2, 1' });
    await checkOnlyPages(bytes);
    assert.deepEqual(notes, [
      'Taken out of the new file, as it starts something outside the pages: 9 actions.',
      '1 link leads to a page that is not in the new file, and no longer does anything.',
    ]);
    const next = await PDFDocument.load(bytes);
    const [second, first] = next.getPages();
    const places = first?.node.Annots();
    assert.ok(second !== undefined && places !== undefined);
    const shown = places.asArray().map((_, i) => {
      const d = places.lookup(i, PDFDict);
      return String(d.get(PDFName.of('Dest')) ?? d.lookup(PDFName.of('A')) ?? '').replace(/\s+/g, ' ');
    });
    assert.deepEqual(shown.slice(0, 5), ['', '', '', '', '']);
    assert.match(shown[5] ?? '', /example\.org\/garden/);
    assert.match(shown[6] ?? '', /NextPage/);
    assert.equal(shown[7], `[ ${second.ref.toString()} /XYZ 0 700 null ]`);
    assert.equal(shown[8], '');
    assert.equal(shown[9], `[ ${second.ref.toString()} /Fit ]`);
    // The page that was not asked for went with its link before.
    const objects = next.context.enumerateIndirectObjects().map(([, o]) => o);
    assert.equal(
      objects.filter((o) => o instanceof PDFDict && String(o.get(PDFName.of('Type'))) === '/Page').length,
      2,
    );
    await refuses(checkOnlyPages(old), /a script|an action of the kind/, 'tool_failed');
  });

  it('a layer that is switched off stays so, and the answer names it', async () => {
    for (const isAll of [false, true]) {
      const pdf = await PDFDocument.load(
        makePdf([[[50, 700, 'one']], [[50, 700, 'two']], [[50, 700, 'three']]]),
      );
      const { context } = pdf;
      const layer = (name: string): PDFRef =>
        context.register(context.obj({ Type: 'OCG', Name: PDFString.of(name) }));
      const [margin, plan, elsewhere] = [layer('margin'), layer('plan'), layer('of page three')];
      const on = (page: number, layers: PDFRef[]): void => {
        const names = Object.fromEntries(layers.map((ref, i) => [`L${i}`, ref]));
        const { node } = pdf.getPage(page);
        node.set(PDFName.of('Resources'), context.obj({ Properties: names }));
      };
      on(0, [margin, plan]);
      on(1, [margin]);
      on(2, [elsewhere]);
      const start = isAll ? { BaseState: 'OFF', ON: [plan] } : { OFF: [margin, elsewhere] };
      pdf.catalog.set(
        PDFName.of('OCProperties'),
        context.obj({
          OCGs: [margin, plan, elsewhere],
          D: { ...start, AS: [{ Event: 'Print', Category: ['Print'], OCGs: [plan, elsewhere] }] },
        }),
      );
      const old = Buffer.from(await pdf.save({ useObjectStreams: false }));
      const { bytes, notes } = await pagesOf(old, { keep: '2, 1' }, old);
      await checkOnlyPages(bytes);
      assert.match(notes.join('\n'), /Switched off .+: the layers "margin", "margin", "of page three"\./);
      const next = await PDFDocument.load(bytes);
      const settings = next.catalog.lookup(PDFName.of('OCProperties'), PDFDict);
      const nameOf = (list: PDFArray): string[] =>
        list
          .asArray()
          .map((ref) => next.context.lookup(ref, PDFDict).lookup(PDFName.of('Name'), PDFString).decodeText());
      const d = settings.lookup(PDFName.of('D'), PDFDict);
      assert.deepEqual(nameOf(d.lookup(PDFName.of('OFF'), PDFArray)).sort(), [
        'margin',
        'margin',
        'of page three',
      ]);
      assert.equal(d.lookup(PDFName.of('AS'), PDFArray).size(), 2);
      // One file alone brings only the layers of its own pages.
      const { bytes: one } = await pagesOf(old, { keep: '2' });
      const all = (await PDFDocument.load(one)).catalog.lookup(PDFName.of('OCProperties'), PDFDict);
      assert.equal(all.lookup(PDFName.of('OCGs'), PDFArray).size(), 1);
      next.catalog.delete(PDFName.of('OCProperties'));
      const lost = Buffer.from(await next.save({ useObjectStreams: false }));
      await refuses(checkOnlyPages(lost), /a layer is in it/, 'tool_failed');
    }
  });

  it('a file that is attached to a page, and what a program keeps with it, stay behind', async () => {
    const pdf = await PDFDocument.load(makePdf([[[50, 700, 'one']]]));
    const { context } = pdf;
    const { node } = pdf.getPage(0);
    const file = context.register(
      context.obj({
        ...{ Type: 'Filespec', F: PDFString.of('invoice.exe') },
        EF: { F: context.register(context.stream('MZ secret')) },
      }),
    );
    const pin = { Type: 'Annot', Subtype: 'FileAttachment', Rect: [0, 0, 9, 9], FS: file };
    node.set(PDFName.of('Annots'), context.obj([context.register(context.obj(pin))]));
    node.set(PDFName.of('AF'), context.obj([file]));
    node.set(PDFName.of('PieceInfo'), context.obj({ Drawer: { Private: PDFString.of('draft of Ana') } }));
    const old = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const { bytes, notes } = await pagesOf(old, { keep: '1' });
    assert.deepEqual(notes, ['Not in the new file: 1 file that was attached to a page.']);
    assert.doesNotMatch(bytes.toString('latin1'), /invoice\.exe|MZ secret|draft of Ana|PieceInfo/);
    await checkOnlyPages(bytes);
    await refuses(checkOnlyPages(old), /a file is attached to it/, 'tool_failed');
  });
});
