import { extname } from 'node:path';

const DOCUMENTS = new Set([
  ...['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.xlsm', '.ppt', '.pptx', '.pages', '.numbers', '.key'],
  ...['.odt', '.ods', '.odp', '.rtf', '.epub'],
]);
/**
 * The part that listens takes what the frameworks of macOS open. `.ogg`, `.oga`, `.opus`, `.webm`, `.mkv` and `.avi` are not
 * among it: they would need a decoder of their own, native code that reads the files of strangers. So a copy is asked for.
 */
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

/** Of the family of HEIC and AVIF: what an iPhone takes, and what stands on many pages of the web. */
const BRANDS: Record<string, string> = {
  ...{ heic: 'image/heic', heix: 'image/heic', hevc: 'image/heic', hevx: 'image/heic' },
  ...{ heim: 'image/heic', heis: 'image/heic', mif1: 'image/heif', msf1: 'image/heif' },
  ...{ avif: 'image/avif', avis: 'image/avif' },
};
/** The kinds that Xinu Host draws. A model gets a JPEG of them, whatever they are. */
const PICTURES: ReadonlySet<string> = new Set([
  ...['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'image/avif'],
  ...['image/tiff', 'image/bmp'],
]);

const PICTURE_SUFFIX = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|tiff?|bmp)$/i;
/** Whether a file that came with a message is a picture. Who opens it finds out whether that is true. */
export const isPictureFile = (name: string, mediaType: string): boolean =>
  PICTURES.has(mediaType) || (mediaType === 'application/octet-stream' && PICTURE_SUFFIX.test(name));

/** The media type of a picture, by its first bytes: a name can say anything. */
export function pictureType(data: Uint8Array): string | null {
  const head = Buffer.from(data.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (/^RIFF[^]{4}WEBP/.test(head)) return 'image/webp';
  if (head.startsWith('II*\0') || head.startsWith('MM\0*')) return 'image/tiff';
  if (head.startsWith('BM') && data.byteLength > 26 && head.slice(6, 10) === '\0\0\0\0') return 'image/bmp';
  return head.slice(4, 8) === 'ftyp' ? (BRANDS[head.slice(8, 12)] ?? null) : null;
}
