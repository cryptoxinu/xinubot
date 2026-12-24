import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeBook, makeCsv } from '../../../src/documents/make/book.ts';
import { checkMade } from '../../../src/documents/make/check.ts';
import { makeDeck } from '../../../src/documents/make/deck.ts';
import { makePdf } from '../../../src/documents/make/pdf.ts';
import type { NewFile } from '../../../src/documents/make/spec.ts';
import { makeWord } from '../../../src/documents/make/word.ts';
import { open } from '../../../src/documents/parse.ts';

/** A new file of a kind, read back by the check that stands between it and the disk. */
export async function madeFile(file: NewFile, isUntrusted = false): Promise<Buffer> {
  const bytes = await (async (): Promise<Buffer> => {
    switch (file.kind) {
      case 'xlsx':
        return makeBook(file.sheets, { formulasAsText: isUntrusted }).bytes;
      case 'csv':
        return makeCsv(file.sheets, { isUntrusted }).bytes;
      case 'docx':
        return makeWord(file.markdown);
      case 'pptx':
        return makeDeck(file.slides);
      case 'pdf':
        return makePdf(file.markdown);
    }
  })();
  await checkMade(bytes, file, await open(bytes, { name: `new.${file.kind}` }));
  return bytes;
}

/** Keeps a new file for somebody to look at, where `XINU_LOOK` names a folder. */
export function keepToLookAt(name: string, bytes: Buffer): void {
  const folder = process.env['XINU_LOOK'];
  if (folder === undefined) return;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), bytes);
}
