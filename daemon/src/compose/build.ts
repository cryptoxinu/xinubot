import type { JsonObject } from '@xinu/proto';
import { madeFile } from '../documents/files.ts';
import type { DocumentWork } from '../documents/module.ts';
import { waysLeft } from '../documents/pdf/by-itself.ts';
import { XinuError } from '../errors.ts';
import { type Built, type Finding, type Wanted, findingsOf } from './checks.ts';
import { markdown } from './print.ts';
import { notRead } from './sources.ts';

/** The text of each page of a file, read by a process that shares nothing with the one that wrote it. */
export async function textsOf(
  documents: DocumentWork,
  bytes: Uint8Array,
  signal: AbortSignal,
  name = 'document.pdf',
): Promise<string[]> {
  const input = madeFile(name, bytes);
  const { answer } = await documents.work({ input }, { work: { is: 'texts' }, signal }).catch(notRead);
  const { pages } = answer;
  if (!Array.isArray(pages) || !pages.every((p) => typeof p === 'string'))
    throw new XinuError('tool_failed', 'the new file could not be read');
  return pages;
}

export interface Checked {
  bytes: Buffer;
  pages: string[];
  findings: Finding[];
  /** What else the model is told of it. */
  told: JsonObject;
}
/** One file from the tree and the values, with all that its checks have found (rules 5 to 9). */
export async function build(
  documents: DocumentWork,
  wanted: Wanted,
  o: { isUntrusted: boolean; signal: AbortSignal; pictures: readonly Uint8Array[] },
): Promise<Checked> {
  const text = markdown(wanted.printed, wanted.values);
  const { bytes } = await documents.editor.build({ kind: 'pdf', markdown: text }, o);
  const pages = await textsOf(documents, bytes, o.signal);
  const built: Built = { bytes, pages, leadsOut: await waysLeft(bytes) };
  return { bytes, pages, findings: findingsOf(built, wanted), told: {} };
}
