import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DocFault } from '../limits.ts';

export type Face = 'regular' | 'bold' | 'italic' | 'both';
/**
 * The letters of a new PDF: those that every Mac has and that may be put into a document. None are shipped with the app.
 */
const ON_THE_MAC = '/System/Library/Fonts/Supplemental';
const OF_THE_MAC: Readonly<Record<Face, string>> = {
  ...{ regular: 'Arial.ttf', bold: 'Arial Bold.ttf' },
  ...{ italic: 'Arial Italic.ttf', both: 'Arial Bold Italic.ttf' },
};
export const FACES = Object.keys(OF_THE_MAC) as Face[];

/** With the same widths, out of a package of the checkout, for tests on machines that are no Mac. */
const IN_THE_CHECKOUT: Readonly<Record<Face, string>> = {
  ...{ regular: 'LiberationSans-Regular.ttf', bold: 'LiberationSans-Bold.ttf' },
  ...{ italic: 'LiberationSans-Italic.ttf', both: 'LiberationSans-BoldItalic.ttf' },
};

/** Signs of currencies that Arial lacks, such as those of the lira, the rouble and the rupee. Its licence is an open one. */
const WITH_SIGNS = join(ON_THE_MAC, 'STIXTwoText.ttf');
export const signsFile = (): Buffer | null => (existsSync(WITH_SIGNS) ? readFileSync(WITH_SIGNS) : null);

export function fontFile(face: Face): Buffer {
  const own = join(ON_THE_MAC, OF_THE_MAC[face]);
  if (existsSync(own)) return readFileSync(own);
  try {
    const reader = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
    return readFileSync(join(dirname(reader), 'standard_fonts', IN_THE_CHECKOUT[face]));
  } catch {
    throw new DocFault(
      'unsupported',
      'this Mac does not have the letters that a PDF is written with (Arial)',
    );
  }
}
