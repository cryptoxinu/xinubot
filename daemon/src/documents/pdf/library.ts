import type { PDFDocument } from '@cantoo/pdf-lib';
import { DocFault } from '../limits.ts';

export type Library = typeof import('@cantoo/pdf-lib');
/** Loaded only for a change, as it is large. */
export const library = (): Promise<Library> => import('@cantoo/pdf-lib');

/** `isAdded`: what changes is to be written behind the old bytes. */
export async function loaded(l: Library, bytes: Buffer, isAdded: boolean): Promise<PDFDocument> {
  try {
    return await l.PDFDocument.load(bytes, {
      ...{ updateMetadata: false, throwOnInvalidObject: true, preserveXFA: true },
      forIncrementalUpdate: isAdded,
    });
  } catch {
    throw new DocFault('unsupported', 'the PDF is locked or not sound, so it is only read and not changed');
  }
}
