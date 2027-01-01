import type { FileKind } from './types.ts';

const BY_TYPE: readonly [RegExp, FileKind][] = [
  [/^application\/(?:x-)?pdf$/, 'pdf'],
  // Before the texts, as a table of values is one.
  [
    /spreadsheet|ms-excel|^text\/(?:csv|tab-separated-values)$|iwork-numbers|x-(?:ofx|qfx)|vnd\.intu\.q[bf][ox]/,
    'sheet',
  ],
  [/presentation|ms-powerpoint|iwork-keynote/, 'slides'],
  [/wordprocessing|msword|opendocument\.text|google-apps\.document|iwork-pages/, 'document'],
  [/^application\/rtf$|^text\//, 'document'],
  [/^image\//, 'picture'],
  [/zip|x-(?:7z|rar|tar|gtar|bzip|xz)|^application\/vnd\.rar|gzip/, 'archive'],
];
/** By the type that a service or this Mac gave the file. */
export const kindOf = (mediaType: string): FileKind => {
  const type = mediaType.toLowerCase().split(';')[0]?.trim() ?? '';
  return BY_TYPE.find(([is]) => is.test(type))?.[1] ?? 'other';
};

const TYPES: Readonly<Record<string, string>> = {
  ...{ pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html' },
  ...{ htm: 'text/html', tsv: 'text/tab-separated-values', rtf: 'application/rtf' },
  ...{ doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' },
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  pages: 'application/x-iwork-pages-sffpages',
  ...{ ofx: 'application/x-ofx', qfx: 'application/x-ofx' },
  numbers: 'application/x-iwork-numbers-sffnumbers',
  key: 'application/x-iwork-keynote-sffkey',
  ...{ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' },
  ...{ heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff' },
  ...{ zip: 'application/zip', '7z': 'application/x-7z-compressed', gz: 'application/gzip' },
  ...{ tar: 'application/x-tar', rar: 'application/vnd.rar' },
};
/** Where nobody has said the type: a file of the disk that was not opened. */
export const typeByEnding = (name: string): string => {
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return Object.hasOwn(TYPES, ending) ? (TYPES[ending] ?? UNKNOWN) : UNKNOWN;
};
const UNKNOWN = 'application/octet-stream';

/** A PDF is a document to whoever asks for one, and a scan is a PDF or a picture. */
const ALSO: Partial<Record<FileKind, readonly FileKind[]>> = {
  document: ['pdf', 'scan'],
  pdf: ['scan'],
  picture: ['scan'],
  // A place that knows nothing of the text in a picture calls it a picture.
  scan: ['picture'],
};
export const isKind = (asked: readonly FileKind[], is: FileKind): boolean =>
  asked.some((k) => k === is || ALSO[k]?.includes(is) === true);

const ENDING =
  /\.(?:pdf|docx?|docm|odt|rtf|txt|md|pages|xlsx?|xlsm|ods|csv|tsv|ofx|qfx|numbers|pptx?|odp|key|jpe?g|png|gif|heic|heif|tiff?|webp|zip|7z|rar|tar|t?gz|html?|eml|gdoc|gsheet)$/i;
/** The name without the ending that says of what kind it is. "Rent 3.5" has none. */
export const withoutEnding = (name: string): string => name.replace(ENDING, '');
/** Words of a question that say of what kind the file is, and that its name does not hold: "the lease pdf". */
export const isKindWord = (word: string): boolean =>
  ENDING.test(`.${word}`) || ['file', 'files', 'document', 'documents', 'attachment'].includes(word);
