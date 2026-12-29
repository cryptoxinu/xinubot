import { needsApp } from '../limits.ts';
import type { NewFile } from '../make/spec.ts';
import { makeWord } from '../make/word.ts';
import { Parts } from '../patch/zip.ts';
import { type Signed, outOf } from '../signed.ts';
import { namesIn, signedOffice } from './office.ts';

/** The place of a picture, which only the printer of PDFs knows. */
const PICTURE = /^\\picture \d+ \d+$/gm;

/** The names that would stand as signatures in a file that is made here. A table in letters alone is signed by nobody. */
export function signedMade(file: NewFile, made: Buffer): Signed[] {
  if (file.kind === 'csv') return [];
  // The same words in a form that is looked through line by line.
  const parts = new Parts(file.kind === 'pdf' ? makeWord(file.markdown.replaceAll(PICTURE, '')) : made);
  return namesIn(parts, signedOffice(parts));
}
/** What is new is signed by nobody, unless the owner has ordered it (R-710). */
export function requireUnsigned(file: NewFile, made: Buffer): void {
  const all = signedMade(file, made);
  if (all.length > 0)
    throw needsApp(
      `${outOf(all).slice(0, 3).join('; ')} would stand in the new file as a signature, which goes in when the owner tells you to sign. If they have, call again with \`signs\`: true; else leave its place empty. Who has signed another document is said in a sentence`,
    );
}
