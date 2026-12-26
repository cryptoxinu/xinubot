import type { MailTarget } from '@xinu/proto';
import { mailAddress } from '../shared/mail-address.ts';
import { visible } from '../../web/fetch/visible.ts';

// A mail as it can leave. Its readers, the subject and the names of files are brought into that form before the owner sees
// them, and what they have approved is never changed after that (rule 26). What comes in is read by the same rules.

/** As the contract allows them, and counted as it counts: a letter that needs two places is two. */
const MOST_SUBJECT = 2000;
const MOST_NAME = 255;
const MOST_ENDING = 100;

/** One line, without signs that nobody sees. Nothing is cut. The same line comes out of it unchanged. */
export const oneLine = (s: string): string =>
  visible(s.toWellFormed().replaceAll(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')).trim();

/** Not longer than this, and never through the middle of a letter. */
const cut = (s: string, most: number): string =>
  s
    .slice(0, most)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd();
export const subjectAsSent = (s: string): string => cut(oneLine(s), MOST_SUBJECT);

/** Several signs in a row that show nothing, also those that count as letters. */
const LONG_BLANK = /[\s\p{Z}\u115f\u1160\u2800\u3164\uffa0]{4,}/gu;
/**
 * The one rule for the name of a file, whether it comes in or goes out. What it is stands at its end, so nothing may push that
 * out of sight: neither a long row of blanks nor a name that is longer than one can be. The same name comes out unchanged.
 */
export const fileName = (name: string): string =>
  cutName(oneLine(name).replaceAll(LONG_BLANK, ' ').replaceAll(/[/\\]/g, '_')).trim();
export const fileNameAsSent = (name: string): string => fileName(name) || 'file';
/** What opens a file is its ending, so that stays, or at least the last of it. */
function cutName(line: string): string {
  if (line.length <= MOST_NAME) return line;
  const dot = line.lastIndexOf('.');
  if (dot <= 0) return cut(line, MOST_NAME);
  const ending = line.slice(Math.max(dot, line.length - MOST_ENDING)).replace(/^[\udc00-\udfff]/, '');
  return `${cut(line, MOST_NAME - ending.length)}${ending}`;
}
/** A domain in other letters goes out under its plain name. What is no address stays, and is refused as that. */
const readersAsSent = (all: readonly string[]): string[] => [...new Set(all.map((h) => mailAddress(h) ?? h))];

/** The target with readers, a subject and names that a mail carries as they are. */
export const asSent = (t: MailTarget): MailTarget => ({
  ...t,
  ...{ to: readersAsSent(t.to), cc: readersAsSent(t.cc), bcc: readersAsSent(t.bcc) },
  subject: subjectAsSent(t.subject),
  attachments: t.attachments.map((f) => ({ ...f, name: fileNameAsSent(f.name) })),
});
