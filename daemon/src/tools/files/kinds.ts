import { extname } from 'node:path';

const DOCUMENTS = new Set([
  ...['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.xlsm', '.ppt', '.pptx', '.pages', '.numbers', '.key'],
  ...['.odt', '.ods', '.odp', '.rtf', '.epub'],
]);
const SOUND = new Set([
  ...['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.oga', '.opus', '.flac', '.aiff', '.caf', '.amr'],
  ...['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'],
]);

/** What no tool of this lane can read: a document that needs a program of its own, or sound and film. */
export function unreadKind(name: string, mediaType = ''): 'document' | 'sound' | null {
  const suffix = extname(name).toLowerCase();
  if (DOCUMENTS.has(suffix) || /^application\/(?:pdf|rtf|msword|vnd\.(?:ms-|openxml|oasis))/.test(mediaType))
    return 'document';
  return SOUND.has(suffix) || /^(?:audio|video)\//.test(mediaType) ? 'sound' : null;
}

/** The media type of a picture that models read, by its first bytes: a name can say anything. */
export function pictureType(data: Uint8Array): string | null {
  const head = Buffer.from(data.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  return /^RIFF[^]{4}WEBP/.test(head) ? 'image/webp' : null;
}
