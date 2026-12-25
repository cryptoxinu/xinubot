import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import type { JsonObject } from '@xinu/proto';
import type { FieldValues } from '../../src/documents/pdf/change.ts';
import { checkFilled } from '../../src/documents/pdf/compare.ts';
import { ownersPart, valuesIn } from '../../src/documents/pdf/read.ts';
import { type Change, carryOut } from '../../src/documents/work.ts';
import { readFile, refuses, tagOf } from './support/books.ts';
import { keepToLookAt, madeForm } from './support/made.ts';
import { WITH_REAL, officeForm, realForm, signedForm, signer } from './support/signed.ts';

/** The change by one step and its check by the other one, as two processes do it. */
async function carried(old: Buffer, change: Change): Promise<{ next: Buffer; answer: JsonObject }> {
  const given = { name: 'a.pdf', tag: tagOf(old) };
  const work = { is: 'write', change } as const;
  const { made, stated, answer } = await carryOut({ files: { input: given }, work }, () => old);
  assert.ok(made !== undefined && stated !== undefined);
  await carryOut({ files: { input: given, next: given }, work: { is: 'check', change }, stated }, (name) =>
    name === 'next' ? made : old,
  );
  return { next: made, answer };
}
const fill = (old: Buffer, fields: FieldValues): ReturnType<typeof carried> =>
  carried(old, { op: 'fill', fields });
const LEFT_OUT = 'Filled in a copy. The publisher’s own signature is not in the copy.';
const KEPT = 'Filled in a copy. The publisher’s own signature is still in it, and it holds.';
const TO_SIGN = 'Nothing was signed. The signature and its date are for the owner to fill in.';

/** Nothing that a viewer would warn of: no signature, no rights of one, no older description, no script about it. */
async function isClean(bytes: Buffer): Promise<void> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true });
  const whole = [pdf.catalog, ...pdf.context.enumerateIndirectObjects().map(([, o]) => o)].join('\n');
  assert.doesNotMatch(whole, /\/(Perms|ByteRange|DocMDP|UR3|XFA|NeedsRendering|JavaScript|DSS)\b/);
  const form = pdf.catalog.getAcroForm()?.dict;
  assert.equal(form?.has(PDFName.of('Fields')), true);
}

const P1 = 'topmostSubform[0].Page1[0].';
const W4: FieldValues = {
  [`${P1}Step1a[0].f1_01[0]`]: 'Robin Q.',
  [`${P1}Step1a[0].f1_02[0]`]: 'Example',
  [`${P1}Step1a[0].f1_03[0]`]: '12 Sample Street',
  [`${P1}Step1a[0].f1_04[0]`]: 'Springfield, IL 62701',
  [`${P1}f1_05[0]`]: '000-12-3456',
  [`${P1}c1_1[1]`]: true,
  [`${P1}Step3_ReadOrder[0].f1_06[0]`]: '4,600',
  [`${P1}f1_08[0]`]: '4,600',
  [`${P1}f1_11[0]`]: '25',
};
const W9: FieldValues = {
  [`${P1}f1_01[0]`]: 'Robin Q. Example',
  [`${P1}f1_02[0]`]: 'Example Garden Plots',
  [`${P1}Boxes3a-b_ReadOrder[0].c1_1[0]`]: true,
  [`${P1}Address_ReadOrder[0].f1_07[0]`]: '12 Sample Street',
  [`${P1}Address_ReadOrder[0].f1_08[0]`]: 'Springfield, IL 62701',
  [`${P1}f1_09[0]`]: 'Sample Office Ltd., 1 Main Street',
  [`${P1}f1_11[0]`]: '000',
  [`${P1}f1_12[0]`]: '12',
  [`${P1}f1_13[0]`]: '3456',
};

describe('pdf.publisher', () => {
  for (const [name, fields, count] of [
    ['fw4', W4, 98],
    ['fw9', W9, 23],
  ] as const)
    it(
      `the real ${name}, which its publisher has signed, is filled in a clean copy and every field reads back`,
      WITH_REAL,
      async () => {
        const old = realForm(name);
        const was = await valuesIn(old);
        assert.equal(was.size, count);
        const { next, answer } = await fill(old, fields);
        keepToLookAt(`${name}.pdf`, next);
        assert.deepEqual(answer['notes'], [LEFT_OUT, TO_SIGN]);
        const wanted = Object.entries(fields).map(([k, v]) => [k, v === true ? 'yes' : String(v)] as const);
        assert.deepEqual(await valuesIn(next), new Map([...was, ...wanted]));
        await isClean(next);
        // Filled again it is a form like any other.
        const again = await fill(next, { [`${P1}f1_10[0]`]: '7' });
        assert.deepEqual(again.answer['notes'], [TO_SIGN]);
        assert.ok(again.next.subarray(0, next.length).equals(next));
      },
    );
  it(
    'the names of the fields of the real forms come with the words that stand beside them',
    WITH_REAL,
    async () => {
      const of = async (name: 'fw4' | 'fw9'): Promise<string> => {
        const { text = '' } = await readFile(realForm(name), { part: 'form', n: 1 });
        return text;
      };
      const [w4, w9] = [await of('fw4'), await of('fw9')];
      for (const [text, field, words] of [
        [w4, 'Step1a[0].f1_01[0]', /first name/i],
        [w4, 'f1_05[0]', /social security number/i],
        [w4, 'c1_1[1]', /married filing jointly/i],
        [w4, 'f1_11[0]', /withheld each pay period/],
        [w9, 'f1_01[0]', /1 Name of entity\/individual/],
        [w9, 'Boxes3a-b_ReadOrder[0].c1_1[0]', /Individual\/sole proprietor/],
        [w9, 'Boxes3a-b_ReadOrder[0].c1_1[5]', /LLC\. Enter/],
        [w9, 'f1_14[0]', /Employer identification number/],
      ] as const) {
        const line = text.split('\n').find((l) => l.includes(`${P1}${field}"`)) ?? assert.fail(field);
        assert.match(line, words);
      }
    },
  );
  it('usage rights leave with the copy, and so do the older description and its scripts', async (t) => {
    const old = await officeForm(signer(t));
    await assert.rejects(isClean(old), 'the form has all that is to go');
    const { next, answer } = await fill(old, { name: 'Ana', member: true });
    assert.deepEqual(answer['notes'], [LEFT_OUT, TO_SIGN]);
    await isClean(next);
    const now = await valuesIn(next);
    assert.deepEqual([now.get('name'), now.get('member'), now.get('town')], ['Ana', 'yes', 'Graz']);
    const again = await fill(next, { town: 'Linz' });
    assert.deepEqual(again.answer['notes'], [TO_SIGN]);
    assert.ok(again.next.subarray(0, next.length).equals(next));
    assert.match((await readFile(old, { part: 'form' })).text ?? '', /"name" text: empty \(above: 1 Name of/);
  });
  it('a certification that allows filling is kept where it is whole, and still holds', async (t) => {
    const old = await signedForm(signer(t), { as: 'certified' });
    const { next, answer } = await fill(old, { name: 'Ana Moreau', member: true, size: 'large' });
    keepToLookAt('certified.pdf', next);
    assert.deepEqual(answer['notes'], [KEPT]);
    assert.ok(next.subarray(0, old.length).equals(old));
    assert.equal((await valuesIn(next)).get('name'), 'Ana Moreau');
  });
  it('one that cannot be proven to hold is left out as a whole', async (t) => {
    const sign = signer(t);
    const whole = await signedForm(sign, { as: 'certified' });
    // One byte of what was signed is another one: the version in the first line.
    const touched = Buffer.from(whole);
    touched.write('%PDF-1.6', 0, 'latin1');
    const later = Buffer.concat([whole, Buffer.from('\n% said later\n')]);
    const cases: [string, Buffer][] = [
      ['touched', touched],
      ['not of the whole file', later],
      ['that closes fields', await signedForm(sign, { as: 'certified', locks: true })],
      [
        'with an older description beside it',
        await signedForm(sign, {
          as: 'certified',
          more: (pdf) => {
            pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([]));
          },
        }),
      ],
    ];
    for (const [name, old] of cases) {
      const { next, answer } = await fill(old, { name: 'Ana' });
      assert.deepEqual(answer['notes'], [LEFT_OUT], name);
      await isClean(next);
    }
  });
  it('a form in two descriptions that nobody has signed loses the older one without a word about signatures', async () => {
    const old = await madeForm((pdf) => {
      pdf.getForm().acroForm.dict.set(PDFName.of('XFA'), pdf.context.obj([]));
    });
    const { next, answer } = await fill(old, { name: 'Ana' });
    assert.deepEqual(answer['notes'], []);
    await isClean(next);
  });
});

describe('pdf.signed', () => {
  it('what a person has signed, and what a publisher has closed, is never filled', async (t) => {
    const sign = signer(t);
    for (const [o, words] of [
      [{ as: 'person', isSeen: true }, /somebody has signed/],
      [{ as: 'person' }, /somebody has signed/],
      [{ as: 'certified', allows: 1 }, /allows no change/],
      [{ as: 'certified', isSeen: true, locks: true }, /somebody has signed/],
    ] as const)
      await refuses(fill(await signedForm(sign, o), { name: 'x' }), words, 'needs_app');
  });
  it('it is read, and its pages go into a new file without the signature, which is told', async (t) => {
    const old = await signedForm(signer(t), { as: 'person', isSeen: true });
    assert.match((await readFile(old, { part: 'text' })).text ?? '', /garden plot/);
    const { next, answer } = await carried(old, { op: 'pages', keep: '1' });
    assert.ok(
      JSON.stringify(answer['notes']).includes('The file is signed. The signature is not in the new file.'),
    );
    const whole = [...(await PDFDocument.load(next)).context.enumerateIndirectObjects()].join('\n');
    assert.doesNotMatch(whole, /ByteRange|\/Sig\b/);
    const form = await carried(await officeForm(signer(t)), { op: 'pages', keep: '1' });
    assert.ok(
      JSON.stringify(form.answer['notes']).includes('The publisher’s own signature is not in the new file.'),
    );
  });
});

describe('pdf.owners', () => {
  const contract = (): Promise<Buffer> =>
    madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      const add = (name: string, words: string, x: number, y: number): void => {
        page.drawText(words, { x, y: y - 10, size: 8 });
        form.createTextField(name).addToPage(page, { x, y, width: 150, height: 18 });
      };
      add('f7', 'Signature of applicant', 50, 400);
      add('f8', 'Date', 250, 400);
      add('f9', 'Name in print', 420, 400);
      add('f10', 'Date of birth', 50, 340);
      add('dateSigned', 'Day', 250, 300);
      form.updateFieldAppearances();
    });
  it('a signature and its day stay with the owner, and other days and names do not', async () => {
    const old = await contract();
    for (const name of ['f7', 'f8', 'dateSigned'])
      await refuses(fill(old, { name: 'Ana', [name]: '2027-01-15' }), /only the owner fills in/, 'needs_app');
    const { next, answer } = await fill(old, { f9: 'Ana Moreau', f10: '1990-02-03' });
    keepToLookAt('contract.pdf', next);
    assert.deepEqual(answer['notes'], [TO_SIGN]);
    const now = await valuesIn(next);
    assert.deepEqual([now.get('f7'), now.get('f8'), now.get('dateSigned')], ['', '', '']);
    const { text = '' } = await readFile(old, { part: 'form' });
    assert.match(text, /"f7" signature: only the owner/);
    assert.match(text, /"f8" day of the signature: only the owner/);
    assert.match(text, /"f9" text: empty/);
    assert.match(text, /"size" one of "small", "large": empty/);
  });

  /** A form with these captions, each above its field. */
  const asks = (captions: readonly string[], more: Record<string, string> = {}): Promise<Buffer> =>
    madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      captions.forEach((words, i) => {
        const [x, y] = [50 + (i % 3) * 180, 440 - Math.floor(i / 3) * 48];
        page.drawText(words, { x, y: y + 20, size: 8 });
        form.createTextField(`q${i}`).addToPage(page, { x, y, width: 120, height: 16 });
      });
      for (const [name, text] of Object.entries(more)) form.getTextField(name).setText(text);
      form.updateFieldAppearances();
    });
  it('initials and other words for a name by hand are for the owner too, in four languages', async () => {
    const theirs = [
      ...[
        'Initials',
        'Initial here',
        'Sign here',
        'Sign',
        'Signed',
        'Signed by',
        'Applicant_Sign',
        'Employee Sig',
      ],
      ...['Paraphe', 'Handzeichen', 'Hier unterschreiben', 'Unterschrieben von', 'Unterzeichnet von', 'gez.'],
      ...[
        'Iniciales',
        'Firme aqu\u00ed',
        'Firmado por',
        'R\u00fabrica',
        'Signez ici',
        'Sign\u00e9 par',
        'Initiales',
      ],
      ...[
        'Name and signature',
        'Name, Unterschrift',
        'Signature / printed name',
        'Signature and title',
        'Title and signature',
        'Initial',
        'Employee initial',
        'Signed for and on behalf of the Seller',
        'Signed, employee',
        'Authorised signatory',
        'Authorized Signatory:',
        'Sign in this box',
        'Firma y sello',
        'Nombre y firma del solicitante',
        'Unterschreiben',
        'Stempel und Unterschrift',
        'Datum, Unterschrift',
        'Signature, date',
        'Date and signature',
        'Nom et signature',
      ],
    ];
    const old = await asks(theirs.slice(0, 3));
    for (let from = 0; from < theirs.length; from += 24) {
      const some = theirs.slice(from, from + 24);
      const { owners } = await ownersPart(await asks(some));
      assert.deepEqual(
        some.filter((_, i) => !owners.has(`q${i}`)),
        [],
      );
    }
    await refuses(fill(old, { q0: 'Ana Moreau' }), /only the owner fills in/, 'needs_app');
    const open = [
      ...[
        'First name and middle initial',
        'Middle initials',
        'Name of who signed',
        'Call sign',
        'Zodiac sign',
      ],
      ...[
        'Firma',
        'Design',
        'Assigned to',
        'Signal',
        'Unterzeichner (Name)',
        'Significant other',
        'Parapharmacy',
        'Name of signatory',
        'E-mail of the signatory',
        'Initial payment',
        'Initial deposit and date',
        'Sign-in name',
        'Your first name and initial',
      ],
    ];
    // Many forms say it in the name of the field alone.
    const names = ['EmpInitial', 'SigEmployee', 'MiddleInitial', 'SignalStrength', 'InitialDeposit'];
    const named = await madeForm((pdf) => {
      for (const [i, name] of names.entries())
        pdf
          .getForm()
          .createTextField(name)
          .addToPage(pdf.getPage(0), { x: 50, y: 60 + i * 60, width: 90, height: 14 });
    });
    assert.deepEqual([...(await ownersPart(named)).owners.keys()], ['EmpInitial', 'SigEmployee']);
    const { owners } = await ownersPart(await asks(open));
    assert.deepEqual(
      [...owners.keys()].map((n) => open[Number(n.slice(1))]),
      [],
    );
    await fill(await asks(open), Object.fromEntries(open.map((_, i) => [`q${i}`, 'x'])));
    // `Firma` is a company in German and a signature in Spanish.
    await refuses(
      fill(await asks(['Fecha', 'Firma']), { q1: 'Ana' }),
      /only the owner fills in/,
      'needs_app',
    );
  });
  it('above a name that is typed in as a signature nothing is changed any more', async () => {
    const words = ['Amount', 'Signature'];
    const says = /"q1" is filled in already, .+ signature whose writer never saw it/;
    for (const typed of [
      ...['Robin Example', 'gez. Anna Muster', 'gezeichnet Anna Muster', 'Signed by Anna Muster'],
      ...['Digitally signed by Anna Muster', 'Electronic signature: Anna Muster', '/s/ Anna Muster'],
      ...['Anna Muster (signature)', '\u2713', 'x'],
    ]) {
      const old = await asks(words, { q0: '100', q1: typed });
      await refuses(fill(old, { q0: '9999' }), says, 'needs_app');
    }
    for (const placeholder of [
      ...['Sign here', '______', '', 'Signature of applicant', 'Please sign here', 'X ______'],
      ...['Hier unterschreiben', 'Unterschrift Arbeitnehmer', 'Firme aqu\u00ed', 'Signez ici'],
    ])
      await fill(await asks(words, { q0: '100', q1: placeholder }), { q0: '200' });
  });
  it('a day of the signature that is filled in counts as one, alone or with the name', async () => {
    for (const [caption, typed] of [
      ['Datum, Unterschrift', '1.12.2026 Anna Muster'],
      ['Date and signature', 'Anna Muster, 1 Dec 2026'],
      ['Date of signature', '2026-12-01'],
    ] as const) {
      const old = await asks(['Amount', caption], { q0: '100', q1: typed });
      await refuses(fill(old, { q0: '9999' }), /"q1" is filled in already/, 'needs_app');
    }
    for (const typed of ['TT.MM.JJJJ', 'dd/mm/yyyy', ''])
      await fill(await asks(['Amount', 'Date of signature'], { q0: '100', q1: typed }), { q0: '200' });
    // The words say it, wherever they stand.
    const old = await asks(['Amount', 'Remarks'], { q0: '100', q1: 'Digitally signed by Anna Muster' });
    await refuses(fill(old, { q0: '9999' }), /"q1" is filled in already/, 'needs_app');
    const other = await asks(['Amount', 'Remarks'], { q0: '100', q1: 'The lease was signed by both.' });
    await fill(other, { q0: '9999' });
  });
  it('the block at the end of a contract is for the owner, and the lines beside it are not', async () => {
    const old = await madeForm((pdf) => {
      const [page, form] = [pdf.getPage(0), pdf.getForm()];
      const text = (words: string, x: number, y: number): void => page.drawText(words, { x, y, size: 8 });
      const add = (name: string, y: number): void =>
        form.createTextField(name).addToPage(page, { x: 200, y, width: 150, height: 14 });
      text('By:', 184, 404);
      add('a', 400);
      text('Per', 184, 374);
      add('b', 370);
      text('Signature', 220, 361);
      text('Name:', 170, 324);
      add('c', 320);
      text('Signature ______________', 220, 309);
      text(
        'I declare that all of this is true and complete and that nothing was left out. Signature',
        60,
        284,
      );
      add('d', 280);
      // Each caption stands over its field, and the one of the next is no part of this one.
      text('Total', 200, 256);
      add('e', 240);
      text('Signature', 200, 216);
      add('f', 200);
      form.updateFieldAppearances();
    });
    for (const name of ['a', 'b', 'd', 'f'])
      await refuses(fill(old, { [name]: 'Ana' }), /only the owner fills in/, 'needs_app');
    await fill(old, { c: 'Ana Moreau', e: '100' });
  });
});

describe('pdf.hidden_signature', () => {
  it('a signature that lies within its field is found, also beside the rights that a publisher gave', async (t) => {
    const within = (pdf: PDFDocument): void => {
      const { context } = pdf;
      const range = {
        Type: 'Sig',
        Filter: 'Adobe.PPKLite',
        ByteRange: [0, 1, 2, 3],
        Contents: PDFString.of('x'),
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
    ])
      await refuses(fill(old, { name: 'Ana' }), /somebody has signed this PDF/, 'needs_app');
  });
});

describe('pdf.check', () => {
  it('a copy in which anything else has changed does not pass', async (t) => {
    const old = await signedForm(signer(t), { as: 'usage' });
    const { next } = await fill(old, { name: 'Ana' });
    await checkFilled(old, next, { name: 'Ana' });
    const changed = async (how: (pdf: PDFDocument) => void): Promise<Buffer> => {
      const pdf = await PDFDocument.load(next, { updateMetadata: false });
      how(pdf);
      return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
    };
    const cases: [(pdf: PDFDocument) => void, RegExp][] = [
      [(pdf) => pdf.getPage(0).drawText('and a fee of 100'), /something else has changed/],
      [(pdf) => pdf.addPage(), /something else has changed/],
      [(pdf) => pdf.getForm().getTextField('town').setText('Linz'), /something else has changed/],
      [(pdf) => pdf.setTitle('Another one'), /something else has changed/],
      [(pdf) => pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({})), /Perms is left in it/],
    ];
    for (const [how, words] of cases)
      await refuses(checkFilled(old, await changed(how), { name: 'Ana' }), words, 'tool_failed');
    await refuses(checkFilled(old, old, { name: 'Ana' }), /nobody here can judge/, 'tool_failed');
  });
});
