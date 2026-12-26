import { Parts } from './patch/zip.ts';
import { library, loaded } from './pdf/library.ts';
import { ownersPart } from './pdf/read.ts';
import { signaturesIn } from './pdf/signatures.ts';
import { partOf, standingIn } from './pdf/take-out.ts';
import { readsSigned } from './signed.ts';
import type { Doc } from './text.ts';
import { digitalIn } from './unsign/digital.ts';
import { signedOffice } from './unsign/office.ts';

/** Up to here a file is looked through for signatures by hand each time that it is read. Digital ones are always told. */
const [MOST_PAGES, MOST_BYTES, MOST_MS] = [50, 5_000_000, 5_000];
/** A larger PDF is not opened a second time for this, as reading it must not end for want of memory. */
const MOST_OF_PDF = 20_000_000;
const cpuMs = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const DIGITAL_ONLY = 'The file holds a digital signature, and who has signed could not be read.';
const NOT_LOOKED = 'Whether it is signed was not checked.';

/** Whether an Office file is signed, by whom and when, so that it is known before anybody tries a change (R-548). */
export function officeSigned(bytes: Buffer): string[] {
  let digital: string[] = [];
  try {
    const parts = new Parts(bytes);
    digital = readsSigned(digitalIn(parts).standing);
    return bytes.length > MOST_BYTES ? digital : readsSigned(signedOffice(parts).standing);
  } catch {
    // It is looked at with the eyes of a change, which takes fewer files than are read. It is read all the same.
    return digital.length > 0 ? digital : [NOT_LOOKED];
  }
}
/** The same of a PDF. Nothing is said when nothing was found, as nobody can be sure of that from here. */
export async function pdfSigned(bytes: Buffer, pages: number): Promise<string[]> {
  // What a signature covers is written into the file as it is, whatever else is packed.
  const isDigital = bytes.includes('/ByteRange');
  if (bytes.length > MOST_OF_PDF) return isDigital ? [DIGITAL_ONLY] : [];
  if (!isDigital && pages > MOST_PAGES) return [];
  const until = cpuMs() + MOST_MS;
  let looked = 0;
  try {
    const l = await library();
    const pdf = await loaded(l, bytes, false);
    const around = await ownersPart(bytes, () => pages <= MOST_PAGES && cpuMs() < until && ++looked > 0);
    const standing = standingIn(l, pdf, signaturesIn(l, pdf, bytes), around, { keepsPublished: true });
    const told = readsSigned(standing, around.beside, around.fixed.map(partOf));
    return told.length > 0 || looked === pages || pages > MOST_PAGES
      ? told
      : [`Only ${looked} of ${pages} pages were looked at for signatures.`];
  } catch {
    // It is read all the same. A change says by itself what is wrong with the file.
    return isDigital ? [DIGITAL_ONLY] : [];
  }
}
/** The parts of a document with which a reader begins. */
export const isFirstLook = (o: { part?: string; query?: string; offset?: number }): boolean =>
  o.query === undefined &&
  o.offset === undefined &&
  ['outline', 'text', 'form'].includes(o.part ?? 'outline');
export const docSigned = (doc: Doc, bytes: Buffer): Promise<string[]> | string[] =>
  doc.kind === 'pdf'
    ? pdfSigned(bytes, doc.count)
    : doc.kind === 'docx' || doc.kind === 'pptx'
      ? officeSigned(bytes)
      : [];
