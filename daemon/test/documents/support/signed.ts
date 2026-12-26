import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  type PDFDict,
  type PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  type PDFObject,
} from '@cantoo/pdf-lib';
import { tempRoot } from '../../support/temp-store.ts';
import { madeForm } from './made.ts';
import { byCommand } from '../../../../tools/src/skips.ts';

/** Room for a signature in the file, in bytes, and the numbers that stand for the range until it is known. */
const [ROOM, NOT_YET] = [6_000, 1_111_111_111];

/** Signs with a key that lives as long as the test, as a program for signing does it: over all bytes but its own. */
export function signer(t: TestContext): (bytes: Buffer) => Buffer {
  const folder = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  const [key, cert, data] = ['key.pem', 'cert.pem', 'data'].map((n) => join(folder, n)) as [
    ...[string, string, string],
  ];
  const run = (...args: string[]): Buffer => execFileSync('openssl', args, { stdio: 'pipe' });
  run(
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '30'],
    ...['-subj', '/CN=Example Office'],
  );
  return (bytes) => {
    const from = bytes.indexOf(`<${'0'.repeat(ROOM * 2)}>`);
    const to = from + ROOM * 2 + 2;
    const range = [0, from, to, bytes.length - to];
    const text = bytes.toString('latin1');
    const holder = new RegExp(`/ByteRange \\[ 0 ${NOT_YET} ${NOT_YET} ${NOT_YET} \\]`);
    const at = holder.exec(text) ?? new RegExp(`/ByteRange\\s*\\[[^\\]]*\\]`).exec(text);
    if (at === null || from < 0) throw new Error('no room for a signature');
    const next = Buffer.from(bytes);
    next.write(`/ByteRange [${range.join(' ')}`.padEnd(at[0].length - 1), at.index, 'latin1');
    writeFileSync(data, Buffer.concat([next.subarray(0, from), next.subarray(to)]));
    const args = ['cms', '-sign', '-binary', '-in', data, '-signer', cert, '-inkey', key];
    const cms = run(...args, '-md', 'sha256', '-outform', 'DER');
    next.write(cms.toString('hex'), from + 1, 'latin1');
    return next;
  };
}

/** What a signature is for: of a person, of the publisher who certifies the form, or one that opens it for a viewer. */
export interface Signs {
  as: 'person' | 'certified' | 'usage';
  allows?: number;
  locks?: boolean;
  isSeen?: boolean;
  /** Puts in more, before it is signed. */
  more?: (pdf: PDFDocument) => void;
}
export async function signedForm(sign: (bytes: Buffer) => Buffer, o: Signs): Promise<Buffer> {
  const N = (name: string): PDFName => PDFName.of(name);
  const form = await madeForm((pdf) => {
    const { context } = pdf;
    const transform = (method: string, params: Record<string, PDFObject | string | number>): PDFDict =>
      context.obj({
        ...{ Type: 'SigRef', TransformMethod: method },
        TransformParams: context.obj({ Type: 'TransformParams', ...params }),
      });
    const signature = context.obj({
      ...{ Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached' },
      ByteRange: [0, NOT_YET, NOT_YET, NOT_YET],
      Contents: PDFHexString.of('0'.repeat(ROOM * 2)),
    });
    if (o.as === 'certified')
      signature.set(
        N('Reference'),
        context.obj([
          transform('DocMDP', { P: o.allows ?? 2, V: '1.2' }),
          ...(o.locks === true ? [transform('FieldMDP', { Action: 'All', V: '1.2' })] : []),
        ]),
      );
    if (o.as === 'usage')
      signature.set(N('Reference'), context.obj([transform('UR3', { Form: context.obj(['FillIn']) })]));
    const ref = context.register(signature);
    if (o.as !== 'person')
      pdf.catalog.set(N('Perms'), context.obj({ [o.as === 'usage' ? 'UR3' : 'DocMDP']: ref }));
    if (o.as !== 'usage') {
      const page = pdf.getPage(0);
      const field = context.register(
        context.obj({
          ...{ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText('signed'), V: ref },
          ...{ Rect: o.isSeen === true ? [200, 400, 400, 440] : [0, 0, 0, 0], F: 132, P: page.ref },
        }),
      );
      pdf.getForm().acroForm.addField(field);
      page.node.addAnnot(field);
      pdf.getForm().acroForm.dict.set(N('SigFlags'), PDFNumber.of(3));
    }
    o.more?.(pdf);
  });
  return sign(form);
}

/**
 * A form as a tax office publishes it: in two descriptions (AcroForm and XFA), with the scripts of Adobe's designer and
 * opened for Adobe's Reader by a signature of its publisher.
 */
export const officeForm = (sign: (bytes: Buffer) => Buffer): Promise<Buffer> =>
  signedForm(sign, {
    as: 'usage',
    more: (pdf) => {
      const { context, catalog } = pdf;
      const add = (text: string): PDFObject => context.register(context.flateStream(text));
      const [page] = pdf.getPages();
      page?.drawText('1 Name of entity or person', { x: 200, y: 744, size: 8 });
      page?.drawText('Signature of applicant', { x: 50, y: 300, size: 8 });
      const form = pdf.getForm().acroForm.dict;
      const parts = ['template', '<template xmlns="x"/>', 'datasets', '<data><name/></data>'];
      const xfa = parts.map((p, i) => (i % 2 === 0 ? PDFHexString.fromText(p) : add(p)));
      form.set(PDFName.of('XFA'), context.obj(xfa));
      form.set(PDFName.of('SigFlags'), PDFNumber.of(2));
      const script = context.obj({
        S: 'JavaScript',
        JS: add('if (typeof(xfa_installed) == "undefined") app.alert("old");'),
      });
      const scripts = context.obj({
        Names: [PDFHexString.fromText('!ADBE::0100_VersChkStrings'), context.register(script)],
      });
      catalog.set(PDFName.of('Names'), context.obj({ JavaScript: context.register(scripts) }));
    },
  });

/**
 * The forms W-4 and W-9 as the tax office of the United States publishes them. They lie outside of the repository, as
 * nothing here can tell what a file of that kind holds: `XINU_REAL_FORMS` names the folder with `fw4.pdf` and `fw9.pdf`
 * from https://www.irs.gov/pub/irs-pdf/. Without it their tests are skipped.
 */
const REAL = process.env['XINU_REAL_FORMS'];
export const WITH_REAL =
  REAL === undefined
    ? {
        skip: byCommand(
          'the real forms W-4 and W-9 do not lie in the repository, and the same way is tested with one that is built here',
          'daemon/test/documents/signed-forms.test.ts',
        ),
      }
    : {};
export const realForm = (name: 'fw4' | 'fw9'): Buffer => readFileSync(join(REAL ?? '', `${name}.pdf`));
