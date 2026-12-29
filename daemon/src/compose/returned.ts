import { readFile } from 'node:fs/promises';
import type { Labels } from '@xinu/proto';
import { type DocFile, madeFile } from '../documents/files.ts';
import type { DocumentWork } from '../documents/module.ts';
import type { Source } from '../documents/parser-process.ts';
import type { Returned, Unlike } from '../documents/pdf/returned.ts';
import type { ToolContext } from '../tools/types.ts';
import type { Finding } from './checks.ts';
import type { Format, Version } from './rows.ts';
import { notRead } from './sources.ts';

const UNSEEN: Partial<Record<Format, string>> = {
  docx: 'Its pages were not looked at. Open it in Word to see them.',
  pptx: 'Its slides were not looked at. Open it to see them.',
};
/** What the owner has to know of a version beside its findings. */
export const noteOf = (v: Version): string | undefined =>
  !v.isOwners ? UNSEEN[v.format] : v.finished ? NOTHING_ELSE : undefined;
const NOTHING_ELSE = 'Nothing else changed.';
const ONLY_WORDS = 'Only the words were compared, not how the pages look.';
const STILL_EMPTY = 'The place to sign is still empty.';

/** What came back, held against the version that was given out (rule 30). */
export async function compared(
  documents: DocumentWork,
  o: { old: Version; ctx: ToolContext; file: DocFile; labels: string[] },
  signal: AbortSignal,
): Promise<{
  sha256: string;
  format: Format;
  bytes: Buffer;
  labels: Labels;
  findings: Finding[];
  note: string | undefined;
}> {
  const { old, ctx, file } = o;
  const input = madeFile(
    `given.${old.format}`,
    Buffer.concat(await Array.fromAsync(ctx.blobs.open(old.sha256))),
  );
  let bytes = Buffer.alloc(0);
  const other: Source = {
    name: file.name,
    copy: async (to) => {
      const copy = await file.copy(to);
      bytes = await readFile(to);
      return copy;
    },
  };
  const work = { is: 'returned', labels: o.labels } as const;
  const { answer, tags } = await documents.work({ input, other }, { work, signal }).catch(notRead);
  const { changes, unsure, isMarked, format } = answer as unknown as Returned & { format: Format };
  const sha256 = tags.other ?? '';
  const of =
    (check: Finding['check']) =>
    ({ page, detail }: Unlike): Finding => ({
      ...{ check, detail: detail.slice(0, 300) },
      ...(page === undefined ? {} : { page }),
    });
  const findings = [...changes.map(of('returned_change')), ...unsure.map(of('returned_unsure'))];
  const isByWords = old.format !== 'pdf' || format !== 'pdf';
  const notes = [
    ...(findings.length === 0 ? [NOTHING_ELSE] : []),
    ...(isMarked === false ? [STILL_EMPTY] : []),
    ...(isByWords ? [ONLY_WORDS] : []),
  ];
  const { labels } = await file.knownOf(sha256);
  return {
    ...{ sha256, format, bytes, labels, findings },
    note: notes.length === 0 ? undefined : notes.join(' '),
  };
}
