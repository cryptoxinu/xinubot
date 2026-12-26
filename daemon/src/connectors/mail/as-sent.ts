import type { MailTarget } from '@xinu/proto';
import { visible } from '../../web/fetch/visible.ts';

// A mail as it can leave. The subject and the names of files are brought into that form before the owner sees them, and what
// they have approved is never changed after that (rule 26).

/** As the contract allows them. */
const MOST_SUBJECT = 2000;
const MOST_NAME = 255;
const MOST_ENDING = 20;

/** One line, without signs that nobody sees. Nothing is cut. The same line comes out of it unchanged. */
export const oneLine = (s: string): string =>
  visible(s.toWellFormed().replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')).trim();

const cut = (s: string, most: number): string => [...s].slice(0, most).join('').trimEnd();
export const fileNameAsSent = (name: string): string =>
  cutName(oneLine(name).replaceAll(/[/\\]/g, '_') || 'file');
/** What opens a file is its ending, so that stays. */
export function cutName(line: string): string {
  if ([...line].length <= MOST_NAME) return line;
  const at = line.lastIndexOf('.');
  const ending = at > 0 && line.length - at <= MOST_ENDING ? line.slice(at) : '';
  return `${cut(line, MOST_NAME - [...ending].length)}${ending}`;
}

/** The target with a subject and names that a mail carries as they are. */
export const asSent = (t: MailTarget): MailTarget => ({
  ...t,
  subject: cut(oneLine(t.subject), MOST_SUBJECT),
  attachments: t.attachments.map((f) => ({ ...f, name: fileNameAsSent(f.name) })),
});
