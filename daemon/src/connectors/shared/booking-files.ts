import { extname } from 'node:path';
import { isPictureFile, unreadKind } from '../../tools/files/kinds.ts';

/** `closed`: a document that nobody here reads for a journey. The owner is told of it. */
export type BookingFile = 'pdf' | 'picture' | 'words' | 'calendar' | 'pass' | 'word' | 'closed';

/** The logo under a letter is no ticket. */
const SMALL_PICTURE = 20_000;
/** What a mail program adds by itself. */
const BY_ITSELF = /pkcs7|pgp-(?:signature|encrypted|keys)|ms-tnef/;
/** By the media type, or by the name where a program gives a type that says nothing. */
const KINDS: readonly (readonly [kind: BookingFile, type: RegExp, suffix: RegExp])[] = [
  ['pdf', /^application\/pdf$/, /^\.pdf$/],
  ['calendar', /^(?:text\/calendar|application\/ics)$/, /^\.ics$/],
  ['pass', /^application\/vnd\.apple\.pkpass$/, /^\.pkpass$/],
  // Several passes in one file.
  ['closed', /^application\/vnd\.apple\.pkpasses$/, /^\.pkpasses$/],
  ['word', /^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document$/, /^\.docx$/],
];
const WORDS = new Set(['.txt', '.html', '.htm']);

/** Whether a file of a mail can hold a booking, by its facts alone. Null: it cannot, and nobody opens it. */
export function bookingFile(f: { name: string; mediaType: string; size: number }): BookingFile | null {
  const [type = '', suffix] = [
    f.mediaType.toLowerCase().split(';')[0]?.trim(),
    extname(f.name).toLowerCase(),
  ];
  if (BY_ITSELF.test(type) || f.size <= 0) return null;
  const known = KINDS.find(([, types, suffixes]) => types.test(type) || suffixes.test(suffix));
  if (known !== undefined) return known[0];
  if (isPictureFile(f.name, type)) return f.size < SMALL_PICTURE ? null : 'picture';
  if (type === 'text/plain' || type === 'text/html') return 'words';
  if (type === 'application/octet-stream' && WORDS.has(suffix)) return 'words';
  return unreadKind(f.name, type) === 'document' ? 'closed' : null;
}
