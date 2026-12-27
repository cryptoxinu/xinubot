import { extname } from 'node:path';
import { isPictureFile, unreadKind } from '../../tools/files/kinds.ts';

/** `closed`: a document that nobody here reads for a journey. The owner is told of it. */
export type BookingFile = 'pdf' | 'picture' | 'words' | 'closed';

/** The logo under a letter is no ticket. */
const SMALL_PICTURE = 20_000;
/** What a mail program adds by itself, and what repeats the mail for a calendar or a phone. */
const BY_ITSELF = /pkcs7|pgp-(?:signature|encrypted|keys)|^text\/calendar|ms-tnef|vnd\.apple\.pkpass/;
const WORDS = new Set(['.txt', '.html', '.htm']);

/** Whether a file of a mail can hold a booking, by its facts alone. Null: it cannot, and nobody opens it. */
export function bookingFile(f: { name: string; mediaType: string; size: number }): BookingFile | null {
  const [type, suffix] = [f.mediaType.toLowerCase(), extname(f.name).toLowerCase()];
  if (BY_ITSELF.test(type) || f.size <= 0) return null;
  if (type === 'application/pdf' || suffix === '.pdf') return 'pdf';
  if (isPictureFile(f.name, type)) return f.size < SMALL_PICTURE ? null : 'picture';
  if (type === 'text/plain' || type === 'text/html') return 'words';
  if (type === 'application/octet-stream' && WORDS.has(suffix)) return 'words';
  return unreadKind(f.name, type) === 'document' ? 'closed' : null;
}
