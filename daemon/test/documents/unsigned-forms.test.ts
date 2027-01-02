import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { valuesIn } from '../../src/documents/pdf/read.ts';
import { readFile, refuses } from './support/books.ts';
import { asks, draws, fill, fillSigned, over, painted, placeOf, scrawl, wholeOf } from './support/hands.ts';
import { keepToLookAt, madeForm } from './support/made.ts';
import { officeForm, signedForm, signer } from './support/signed.ts';

/** The one sentence for the owner, and what was taken out. */
const saysOf = (answer: JsonObject): string[] =>
  (answer['notes'] as string[]).filter((n) => n.includes('signed again'));
const outOf = (answer: JsonObject): string => (answer['takenOut'] as string[]).join('\n');
/** `hasDay`: a day has gone with it, and only then is it said. */
const again = (who: string, hasDay = false): string[] => [
  `The copy has to be signed again${who}; the old signature ${hasDay ? 'and its day are' : 'is'} not in it.`,
];

describe('pdf.unsigned', () => {
  const words = ['Amount', 'Signature'];
  it('without an order for this file a signed form is left alone, and the answer names the signature', async (t) => {
    const typed = await asks(words, { q0: '100', q1: 'Robin Example' });
    const says = /This file is signed: "q1" .*Robin Example.* with signed: "take_out"/;
    await refuses(fill(typed, { q0: '9999' }), says, 'conflict');
    const drawn = await asks(words, {}, (pdf) => over(pdf, 'Ink', placeOf(1)));
    await refuses(fill(drawn, { q0: '9999' }), /This file is signed: .*page 1/, 'conflict');
    const digital = await signedForm(signer(t), { as: 'person', isSeen: true });
    await refuses(fill(digital, { name: 'x' }), /This file is signed: "signed" .*Example Office/, 'conflict');
  });
  it('told to, the bot fills a copy in which a typed signature is gone, by whatever words it was one', async () => {
    for (const [typed, who] of [
      ...[
        ['Robin Example', ' by Robin Example'],
        ['gez. Anna Muster', ' by Anna Muster'],
        ['gezeichnet Anna Muster', ' by Anna Muster'],
        ['Digitally signed by Anna Muster', ' by Anna Muster'],
        ['Electronic signature: Anna Muster', ' by Anna Muster'],
        ['/s/ Anna Muster', ' by Anna Muster'],
        ['Anna Muster (signature)', ' by Anna Muster'],
      ],
    ] as [string, string][]) {
      const old = await asks(words, { q0: '100', q1: typed });
      const { next, answer } = await fillSigned(old, { q0: '9999' });
      const now = await valuesIn(next);
      assert.deepEqual([now.get('q0'), now.get('q1'), now.get('town')], ['9999', '', 'Graz']);
      assert.deepEqual(saysOf(answer), again(who), typed);
      assert.ok(outOf(answer).includes('"q1"'), outOf(answer));
      // Not in an earlier version within the file either.
      assert.ok(!next.subarray(0, old.length).equals(old));
      if (typed.length > 1) assert.ok(!(await wholeOf(next)).includes(typed), typed);
      // The copy is a form like any other.
      await fill(next, { q0: '1' });
    }
  });
  it('a request to sign is no signature, and the form is filled as any other', async () => {
    for (const placeholder of [
      ...['Sign here', '______', '', 'Signature of applicant', 'Please sign here', 'X ______'],
      ...['Hier unterschreiben', 'Unterschrift Arbeitnehmer', 'Firme aqu\u00ed', 'Signez ici'],
    ]) {
      const old = await asks(words, { q0: '100', q1: placeholder });
      const { next, answer } = await fill(old, { q0: '200' });
      assert.ok(next.subarray(0, old.length).equals(old));
      assert.deepEqual(saysOf(answer), []);
    }
    for (const typed of ['TT.MM.JJJJ', 'dd/mm/yyyy', ''])
      await fill(await asks(['Amount', 'Date of signature'], { q0: '100', q1: typed }), { q0: '200' });
    const other = await asks(['Amount', 'Remarks'], { q0: '100', q1: 'The lease was signed by both.' });
    await fill(other, { q0: '9999' });
  });
  it('the day goes with the signature, alone or in one field with the name, and other days stay', async () => {
    for (const [caption, typed] of [
      ['Datum, Unterschrift', '1.12.2026 Anna Muster'],
      ['Date and signature', 'Anna Muster, 1 Dec 2026'],
    ] as const) {
      const old = await asks(['Amount', caption], { q0: '100', q1: typed });
      await refuses(fill(old, { q0: '9999' }), /This file is signed: "q1"/, 'conflict');
      const { next } = await fillSigned(old, { q0: '9999' });
      assert.equal((await valuesIn(next)).get('q1'), '');
    }
    const old = await asks(['Amount', 'Signature', 'Date', 'Name in print', 'Date of birth'], {
      ...{ q0: '100', q1: 'Robin Example', q2: '1 Dec 2026', q3: 'Robin Example', q4: '1990-02-03' },
    });
    const { next, answer } = await fillSigned(old, { q0: '200' });
    keepToLookAt('unsigned-typed.pdf', next);
    const now = await valuesIn(next);
    assert.deepEqual(
      ['q0', 'q1', 'q2', 'q3', 'q4'].map((n) => now.get(n)),
      ['200', '', '', 'Robin Example', '1990-02-03'],
    );
    assert.deepEqual(saysOf(answer), again(' by Robin Example', true));
    assert.match(outOf(answer), /"q1".*\n.*"q2"/);
  });
  it('where nobody can be sure whether a text is a signature, it stays also by an order and is named', async () => {
    for (const [caption, typed] of [
      ['Authorised signatory', 'Harbour Works'],
      ['Signature', '\u2713'],
      ['Signature', 'x'],
      ['Signature', 'robin example'],
      ['Date of signature', '2026-12-01'],
    ] as const) {
      const by = await asks(['Amount', caption], { q0: '1', q1: typed });
      const { next, answer } = await fillSigned(by, { q0: '2' });
      assert.equal((await valuesIn(next)).get('q1'), typed);
      assert.equal(outOf(answer), '');
      assert.match((answer['notes'] as string[]).join(), /Nobody can tell from here .*page 1, in "q1"/);
    }
  });
  it('several who have signed are all named', async () => {
    const old = await asks(['Amount', 'Signature of tenant', 'Signature of landlord', 'Initials'], {
      ...{ q1: 'Robin Example', q2: 'gez. Anna Muster', q3: 'x' },
    });
    const { next, answer } = await fillSigned(old, { q0: '2' });
    assert.deepEqual(saysOf(answer), again(' by Robin Example and Anna Muster'));
    // It may be somebody's, and may as well be a cross.
    assert.equal((await valuesIn(next)).get('q3'), 'x');
  });
  it('an old signature never comes back, by whichever field it is given', async () => {
    const old = await asks([...words, 'Remarks'], { q1: 'Robin Example' });
    await refuses(fillSigned(old, { q1: 'Robin Example' }), /when the owner tells you to sign/, 'needs_app');
    await refuses(
      fillSigned(old, { q2: 'Signed by Robin Example' }),
      /when the owner tells you to sign/,
      'needs_app',
    );
    // The name in print is no signature, and neither are words about somebody else's.
    await fillSigned(old, { q2: 'Robin Example' });
    await fillSigned(old, { q2: 'Signed by both parties in May' });
  });

  it('a digital signature is removed as a whole, and its field can be signed again', async (t) => {
    const sign = signer(t);
    for (const [name, o] of [
      ['seen', { as: 'person', isSeen: true }],
      ['unseen', { as: 'person' }],
      ['closed by a certification', { as: 'certified', allows: 1 }],
      ['certified where a page shows it', { as: 'certified', isSeen: true, locks: true }],
    ] as const) {
      const old = await signedForm(sign, o);
      const { next, answer } = await fillSigned(old, { name: 'Ana Moreau' });
      keepToLookAt(`unsigned-${name}.pdf`, next);
      assert.equal((await valuesIn(next)).get('name'), 'Ana Moreau', name);
      assert.deepEqual(saysOf(answer), again(' by Example Office'), name);
      assert.doesNotMatch(await wholeOf(next), /\/(ByteRange|Perms|DSS|DocMDP|PPKLite)\b/, name);
      assert.ok(next.indexOf('ByteRange') < 0);
      const { acroField } = (await PDFDocument.load(next)).getForm().getSignature('signed');
      assert.equal(acroField.dict.has(PDFName.of('V')), false);
      await fill(next, { town: 'Linz' });
    }
  });
  it('one that lies within its field goes too, beside whatever a publisher has signed', async (t) => {
    const within = (pdf: PDFDocument): void => {
      const { context } = pdf;
      const range = {
        ...{ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 1, 2, 3] },
        ...{ Contents: PDFString.of('x'), Name: PDFString.of('Anna Muster') },
      };
      const parent = context.register(context.obj({ FT: 'Sig', T: PDFString.of('person') }));
      const widget = {
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: parent,
        Rect: [50, 300, 200, 330],
        V: range,
      };
      const ref = context.register(context.obj(widget));
      context.lookup(parent, PDFDict).set(PDFName.of('Kids'), context.obj([ref]));
      pdf.getForm().acroForm.addField(parent);
      pdf.getPage(0).node.addAnnot(ref);
    };
    const sign = signer(t);
    for (const old of [
      await signedForm(sign, { as: 'usage', more: within }),
      await signedForm(sign, { as: 'certified', more: within }),
      await madeForm(within),
    ]) {
      await refuses(fill(old, { name: 'Ana' }), /This file is signed: "person" .*Anna Muster/, 'conflict');
      const { next, answer } = await fillSigned(old, { name: 'Ana' });
      assert.deepEqual(saysOf(answer), again(' by Anna Muster'));
      assert.doesNotMatch(await wholeOf(next), /ByteRange/);
    }
  });
  it('fields that a signature has closed are open again in the copy, and those of the form stay closed', async (t) => {
    const closes = (pdf: PDFDocument): void => {
      const { context } = pdf;
      const form = pdf.getForm();
      form.getTextField('name').enableReadOnly();
      form.getTextField('remarks').enableReadOnly();
      const params = { Type: 'TransformParams', Action: 'Include', Fields: [PDFString.of('name')], V: '1.2' };
      const by = { Type: 'SigRef', TransformMethod: 'FieldMDP', TransformParams: params };
      for (const [, o] of context.enumerateIndirectObjects())
        if (o instanceof PDFDict && o.has(PDFName.of('ByteRange')))
          o.set(PDFName.of('Reference'), context.obj([by]));
    };
    const old = await signedForm(signer(t), { as: 'person', isSeen: true, more: closes });
    const { next } = await fillSigned(old, { name: 'Ana' });
    assert.equal((await valuesIn(next)).get('name'), 'Ana');
    await refuses(fillSigned(old, { remarks: 'x' }), /closed by whoever made the form/, 'needs_app');
  });
  it('all fields that a signature has closed are open in the copy, but for a total and those of the form', async (t) => {
    const closes =
      (lock: Record<string, unknown>) =>
      (pdf: PDFDocument): void => {
        const { context } = pdf;
        const form = pdf.getForm();
        for (const name of ['name', 'town', 'remarks']) form.getTextField(name).enableReadOnly();
        const js = 'AFSimple_Calculate("SUM", new Array ("name"));';
        const total = form.createTextField('total');
        total.addToPage(pdf.getPage(0), { x: 200, y: 300, width: 100, height: 20 });
        total.enableReadOnly();
        total.acroField.dict.set(
          PDFName.of('AA'),
          context.obj({ C: { S: 'JavaScript', JS: PDFString.of(js) } }),
        );
        const params = { Type: 'TransformParams', V: '1.2', ...lock } as Parameters<typeof context.obj>[0];
        const by = context.obj({ Type: 'SigRef', TransformMethod: 'FieldMDP' });
        by.set(PDFName.of('TransformParams'), context.obj(params as Record<string, string>));
        for (const [, o] of context.enumerateIndirectObjects())
          if (o instanceof PDFDict && o.has(PDFName.of('ByteRange')))
            o.set(PDFName.of('Reference'), context.obj([by]));
      };
    const sign = signer(t);
    const closedIn = async (bytes: Buffer): Promise<string[]> =>
      (await PDFDocument.load(bytes, { updateMetadata: false }))
        .getForm()
        .getFields()
        .flatMap((f) => (f.isReadOnly() ? [f.getName()] : []))
        .sort();
    const both = { Action: 'Include', Fields: [PDFString.of('name'), PDFString.of('town')] };
    const old = await signedForm(sign, { as: 'person', isSeen: true, more: closes(both) });
    const { next } = await fillSigned(old, { name: '5' });
    assert.deepEqual(await closedIn(next), ['remarks', 'total']);
    const again_ = await fill(next, { town: 'Linz' });
    assert.equal((await valuesIn(again_.next)).get('town'), 'Linz');
    await refuses(fill(next, { remarks: 'x' }), /closed by whoever made the form/, 'needs_app');
    const all = await signedForm(sign, { as: 'person', isSeen: true, more: closes({ Action: 'All' }) });
    assert.deepEqual(await closedIn((await fillSigned(all, { name: '5' })).next), ['total']);
  });
  it('a form that is signed in one way and filled in another loses all of it', async (t) => {
    const old = await officeForm(signer(t));
    const pdf = await PDFDocument.load(old, { updateMetadata: false, preserveXFA: true });
    over(pdf, 'Stamp', [150, 295, 300, 330]);
    const signed = Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    const { next, answer } = await fillSigned(signed, { name: 'Ana' });
    assert.deepEqual(saysOf(answer), again(' at "Signature of applicant"'));
    assert.doesNotMatch(await wholeOf(next), /\/(Stamp|Perms|XFA|ByteRange)\b/);
  });
});

describe('pdf.drawn', () => {
  it('a signature that is drawn, stamped or typed over its place is taken out with its day', async () => {
    for (const [subtype, text] of [
      ['Ink', undefined],
      ['Stamp', undefined],
      ['PolyLine', undefined],
      ['FreeText', 'Robin Example'],
    ] as const) {
      const old = await asks(['Amount', 'Signature', 'Date'], { q2: '1 Dec 2026' }, (pdf) => {
        over(pdf, subtype, placeOf(1), text);
        // What somebody has typed elsewhere stays.
        over(pdf, 'FreeText', [50, 100, 200, 120], 'Call me at noon');
      });
      const { next, answer } = await fillSigned(old, { q0: '200' });
      keepToLookAt(`unsigned-${subtype}.pdf`, next);
      const whole = await wholeOf(next);
      assert.ok(!whole.includes(`/Subtype /${subtype}`) || subtype === 'FreeText', subtype);
      assert.ok(!whole.includes('Robin Example') && whole.includes('Call me at noon'));
      assert.equal((await valuesIn(next)).get('q2'), '');
      assert.deepEqual(saysOf(answer), again(text === undefined ? ' at "Signature"' : ` by ${text}`, true));
    }
  });
  it('a line on paper is a place as well, for a name and for its day', async () => {
    const old = await madeForm((pdf) => {
      const page = pdf.getPage(0);
      page.drawText('Signature of tenant ______________________', { x: 50, y: 300, size: 10 });
      page.drawText('Date ____________', { x: 350, y: 300, size: 10 });
      over(pdf, 'Ink', [150, 296, 260, 325]);
      over(pdf, 'FreeText', [380, 298, 450, 312], '1 Dec 2026');
      over(pdf, 'FreeText', [380, 398, 450, 412], '3 Dec 2026');
    });
    const { next, answer } = await fillSigned(old, { name: 'Ana' });
    const whole = await wholeOf(next);
    assert.ok(
      !whole.includes('/Ink') && !whole.includes('1 Dec 2026') && whole.includes('3 Dec 2026'),
      whole,
    );
    assert.equal(saysOf(answer).length, 1);
    assert.match(saysOf(answer)[0] ?? '', /at "Signature of tenant/);
  });
  it('a drawing that stands somewhere else may be one, so it stays and is named; a tick stays without a word', async () => {
    const old = await asks(['Amount'], {}, (pdf) => {
      over(pdf, 'Ink', [300, 100, 420, 140]);
      over(pdf, 'Ink', [202, 572, 214, 584]);
      over(pdf, 'Highlight', [50, 780, 250, 796]);
    });
    const { next, answer } = await fillSigned(old, { q0: '2' });
    assert.equal(outOf(answer), '');
    assert.match(
      (answer['notes'] as string[]).join(),
      /Nobody can tell from here .*: page 1: something drawn\. /,
    );
    assert.equal((await wholeOf(next)).match(/\/Subtype \/Ink/g)?.length, 2);
    assert.match(await wholeOf(next), /\/Highlight/);
  });
  it('nothing in the copy leads to the drawing any more, not its note and not the list of the tags', async () => {
    const old = await asks(['Amount', 'Signature'], {}, (pdf) => {
      const { context } = pdf;
      const ref = over(pdf, 'Stamp', placeOf(1));
      const note = context.register(
        context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [0, 0, 9, 9], Parent: ref }),
      );
      context.lookup(ref, PDFDict).set(PDFName.of('Popup'), note);
      pdf.getPage(0).node.addAnnot(note);
      const tag = context.register(context.obj({ S: 'Annot', K: { Type: 'OBJR', Obj: ref } }));
      pdf.catalog.set(PDFName.of('StructTreeRoot'), context.obj({ Type: 'StructTreeRoot', K: [tag] }));
    });
    const { next } = await fillSigned(old, { q0: '2' });
    assert.doesNotMatch(await wholeOf(next), /\/(Stamp|Popup)\b/);
  });
  it('a picture that a program has put into the field itself goes with it', async () => {
    const old = await asks(['Amount', 'Signature'], {}, (pdf) => {
      const { context } = pdf;
      const [w] = pdf.getForm().getTextField('q1').acroField.getWidgets();
      const drawn = context.flateStream(scrawl([0, 0, 120, 16]), {
        ...{ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 120, 16] },
      });
      w?.dict.set(PDFName.of('AP'), context.obj({ N: context.register(drawn) }));
    });
    await refuses(fill(old, { q0: '2' }), /This file is signed: "q1"/, 'conflict');
    const { next, answer } = await fillSigned(old, { q0: '2' });
    assert.deepEqual(saysOf(answer), again(' at "Signature"'));
    await fill(next, { q0: '3' });
  });
});

describe('pdf.flattened', () => {
  const says = /signature .*part of page 1.*blank form/;
  const place = placeOf(1);
  const paper = [0, 0, 595, 842];
  /** Waves as a pen draws them, within the place. */
  const isInk = (x: number, y: number): boolean => {
    const [left = 0, bottom = 0, right = 0] = place;
    return x > left + 10 && x < right - 10 && Math.abs(y - bottom - 8 - 6 * Math.sin(x / 4)) < 1.2;
  };
  it('one that is part of the page or of a picture cannot be taken out, and a blank form is asked for', async () => {
    const cases: [string, (pdf: PDFDocument) => void][] = [
      ['a picture at the place', (pdf) => painted(pdf, place, isInk)],
      ['a scan of the whole page', (pdf) => painted(pdf, paper, isInk)],
      ['lines of the page', (pdf) => draws(pdf, scrawl(place))],
      ['words that say so', (pdf) => pdf.getPage(0).drawText('/s/ Anna Muster', { x: 60, y: 90, size: 10 })],
    ];
    for (const [name, more] of cases) {
      const old = await asks(['Amount', 'Signature'], {}, more);
      for (const way of [fill, fillSigned])
        await refuses(way(old, { q0: '2' }), says, 'needs_app').catch((e: unknown) => {
          throw new Error(name, { cause: e });
        });
    }
  });
  it('a blank form on paper that was scanned, with its lines and its logo, is filled', async () => {
    const [left = 0, bottom = 0, right = 0] = place;
    const isPrinted = (x: number, y: number): boolean =>
      (Math.abs(y - bottom - 1) < 1 && x > left - 20 && x < right + 20) ||
      (Math.abs(x - left) < 1 && y > 300 && y < 700) ||
      (x > 60 && x < 160 && y > 800 && y < 830);
    const old = await asks(['Amount', 'Signature'], {}, (pdf) => painted(pdf, paper, isPrinted));
    await fill(old, { q0: '2' });
    const logo = await asks(['Amount', 'Signature'], {}, (pdf) => {
      painted(pdf, [450, 790, 550, 830], () => true);
      draws(pdf, scrawl([300, 790, 420, 830]));
      draws(pdf, `q 0.5 w 230 440 120 16 re 230 440 m 350 440 l S Q`);
    });
    await fill(logo, { q0: '2' });
  });
});

describe('pdf.scans', () => {
  /** A page as a fax machine or a scanner writes it: one bit for each dot, all of it white but for `ink`. */
  const scanned = (filter: string | undefined, data: Buffer, wide = 592, high = 842): Promise<Buffer> =>
    asks(['Amount', 'Signature'], {}, (pdf) => {
      const { context } = pdf;
      const image = context.stream(data, {
        ...{ Type: 'XObject', Subtype: 'Image', Width: wide, Height: high },
        ...{ ColorSpace: 'DeviceGray', BitsPerComponent: 1 },
        ...(filter === undefined
          ? {}
          : { Filter: filter, DecodeParms: { K: -1, Columns: wide, Rows: high, EndOfBlock: false } }),
      });
      pdf.getPage(0).node.setXObject(PDFName.of('Scan'), context.register(image));
      draws(pdf, 'q 592 0 0 842 0 0 cm /Scan Do Q');
    });
  it('a blank form that came by fax is filled, and one with writing at the place is not', async () => {
    // In this way of packing a line that is as the one above it takes one bit, and the first one is held against white.
    await fill(await scanned('CCITTFaxDecode', Buffer.alloc(107, 0xff)), { q0: '2' });
    const dots = Buffer.alloc(74 * 842, 0xff);
    const [left = 0, bottom = 0] = placeOf(1);
    for (let x = left + 10; x < left + 90; x += 0.25) {
      const [y, at] = [Math.round(842 - bottom - 8 - 6 * Math.sin(x / 4)), Math.floor(x)];
      dots[y * 74 + (at >> 3)] = (dots[y * 74 + (at >> 3)] ?? 0) & ~(0x80 >> (at & 7));
    }
    await refuses(fill(await scanned(undefined, dots), { q0: '2' }), /part of page 1/, 'needs_app');
  });
});

describe('pdf.unsigned_check', () => {
  it('a copy in which a signature is left, or more is gone than it, does not pass', async () => {
    const old = await asks(
      ['Amount', 'Signature', 'Remarks'],
      { q1: 'Robin Example', q2: 'Two keys' },
      (pdf) => over(pdf, 'Ink', [230, 436, 340, 460]),
    );
    const { next } = await fillSigned(old, { q0: '200' });
    await checkFilled(old, next, { q0: '200' }, {}, 'take_out');
    const changed = async (from: Buffer, how: (pdf: PDFDocument) => void): Promise<Buffer> => {
      const pdf = await PDFDocument.load(from, { updateMetadata: false });
      how(pdf);
      return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    };
    const put = (name: string, text: string | undefined) => (pdf: PDFDocument) =>
      pdf.getForm().getTextField(name).setText(text);
    const cases: [Buffer, RegExp][] = [
      [await changed(next, put('q1', 'Robin Example')), /signature/],
      [await changed(next, (pdf) => over(pdf, 'Ink', placeOf(1))), /signature|something else/],
      [await changed(next, put('q2', undefined)), /something else has changed/],
      [await changed(old, put('q0', '200')), /signature/],
      // The old version within the new file would show it again.
      [Buffer.concat([old, Buffer.from('\n')]), /signature|something else/],
    ];
    for (const [bytes, words] of cases)
      await refuses(checkFilled(old, bytes, { q0: '200' }, {}, 'take_out'), words, 'tool_failed');
    await refuses(checkFilled(old, next, { q0: '200' }), /without an order/, 'tool_failed');
  });
  it('whoever reads the form is told that it is signed', async () => {
    const old = await asks(['Amount', 'Signature', 'Date'], { q1: 'Robin Example', q2: '1 Dec 2026' });
    const { text = '' } = await readFile(old, { part: 'form' });
    assert.match(text, /"q1" signature: filled in, goes in when the owner tells you to sign/);
    assert.match(text, /"q2" day of the signature: filled in/);
    const blank = await readFile(await asks(['Signature']), { part: 'form' });
    assert.match(blank.text ?? '', /"q0" signature: goes in when the owner tells you to sign/);
  });
});
