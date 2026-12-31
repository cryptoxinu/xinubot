import { gunzipSync, inflateSync } from 'node:zlib';
import { longValuesIn } from './long-values.ts';
import { type KeptFile, readKeep } from './xkeep.ts';
import { membersOf } from './zip.ts';

/** The shortest run of letters that counts as words. An address of a computer or a person is not shorter. */
const RUN = 6;
const NOT_WORDS = /[^\t\n\r\x20-\x7e]+/;
/**
 * One of our ids with the next column right behind it, as a database lays them. Read as one word, an id that ends in SK
 * and a digest are a key of Twilio.
 */
const ID_BEFORE_MORE = /01[0-9A-HJKMNP-TV-Z]{24}(?=[0-9a-f])/g;
/**
 * An address for examples with the next column right behind it, as the label of an account and its state. Nothing on the
 * internet ends in a word that only begins with `example`, so no real address is cut in two here.
 */
const EXAMPLE_BEFORE_MORE = /@[\w.-]+\.example(?=[a-z]+(?![\w.-]))/gi;
/** One of our ids, and a word that may be a piece of one. */
const ID = /01[0-9A-HJKMNP-TV-Z]{24}/g;
const PIECE_OF_ID = /(?<!\w)[0-9A-Z]{8,26}(?!\w)/g;
/** A moment in milliseconds, and the last figures of one behind a letter. */
const TIME = /(?<!\d)1\d{12}(?!\d)/g;
const END_OF_TIME = /^[A-Z](\d{8,10})$/;
const HOUR_MS = 60 * 60_000;
/**
 * The name of a public key that a lock of the vault is made for: a digest that everybody may read. The scanner takes any
 * value called "key" that looks like chance for one of a service, so here it is called by what it says.
 */
const LOCKED_FOR = /"key":(?="[\w-]{43}","encapsulated":")/g;
/** One packed thing lies in another at most, as a pack of git in a set. */
const DEEP = 2;
/** What a data folder holds beside texts, by how it begins: the database with its logs, and the lists and packs of git. */
const KINDS = [
  ...['SQLite format 3\0', '\x37\x7f\x06\x82', '\x37\x7f\x06\x83', '\xd9\xd5\x05\xf9'],
  ...['DIRC', 'PACK', '\xfftOc', 'RIDX'],
].map((head) => Buffer.from(head, 'latin1'));
/** Only the backup is sealed: its key is worked out from a word that everybody may read, and no check opens it. */
const SEALED = /^disk\/.+\.age$/;
const AGE = Buffer.from('age-encryption.org/v1\n');

/** A picture that a test has made up: how a real one begins, and nothing but words behind it. */
const PICTURES = ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff\xe0'].map((head) => Buffer.from(head, 'latin1'));
const ONLY_WORDS = /^[\t\n\r\x20-\x7e]+$/;
/** The head of a PDF, and the line behind it that says to other programs that the file is no text. */
const PDF_HEAD = /^(%PDF-\d\.\d\r?\n)%[\x80-\xff]+(?=\r?\n)/;
const PDF_STREAM = /(?<=\bstream\r?\n)[^]*?(?=endstream\b)/g;
/** The letters that a PDF brings with it, as our writer puts them in: a font of TrueType, cut down to what is used. */
const FONT = ['\0\x01\0\0', 'true'];
/** What such a font says for copying: which letters each of its codes stands for. */
const MEANINGS = 'begincmap';
const LIST = /(?<=\bbeginbfchar\b)[^]*?(?=\bendbfchar\b)/g;
const MEANING = /<([0-9a-f]{4})>\s*<((?:[0-9a-f]{4})+)>/gi;
const DRAWN = /<([0-9a-f]+)>/gi;
/** A title or another text about the file, in letters of two bytes. */
const ABOUT = /<feff((?:[0-9a-f]{4})+)>/gi;

/** `isRead`: all of it was understood. What was not may hold anything, whatever words were found in it. */
export interface Words {
  texts: string[];
  isRead: boolean;
}

/**
 * What SQLite leaves of a change that a cut of the power ended before it wrote a row: a head without its first word, four
 * numbers, and nothing. One of them says how long the head is.
 */
const isBareJournal = (b: Buffer): boolean =>
  b.length >= 512 &&
  b.length === b.readUInt32BE(20) &&
  [b.subarray(0, 12), b.subarray(28)].every((part) => part.every((x) => x === 0));

function runsIn(b: Buffer): string {
  const runs = b.toString('latin1').split(NOT_WORDS);
  const words = runs.filter((r) => r.length >= RUN).join('\n');
  return words
    .replace(ID_BEFORE_MORE, '$&\n')
    .replace(EXAMPLE_BEFORE_MORE, '$&\n')
    .replace(LOCKED_FOR, '"for":');
}

/** The text of what git and gzip have made small, wherever it begins in the file. */
function* streamsIn(b: Buffer): Generator<Buffer> {
  for (let at = 0; at + 2 < b.length; at++) {
    const [first, second = 0] = [b[at], b[at + 1]];
    const isZlib = first === 0x78 && (0x7800 + second) % 31 === 0;
    const isGzip = first === 0x1f && second === 0x8b;
    if (!isZlib && !isGzip) continue;
    try {
      yield (isZlib ? inflateSync : gunzipSync)(b.subarray(at));
    } catch {
      // It only looked like one.
    }
  }
}

/** An object of git by itself in its file, or null. */
function objectIn(b: Buffer): { isFile: boolean; body: Buffer } | null {
  if (b[0] !== 0x78) return null;
  try {
    const all = inflateSync(b);
    const [head, kind] = /^(blob|tree|commit|tag) \d+\0/.exec(all.toString('latin1', 0, 32)) ?? [];
    return head === undefined ? null : { isFile: kind === 'blob', body: all.subarray(head.length) };
  } catch {
    return null;
  }
}

const lettersOf = (hex: string): string => Buffer.from(hex, 'hex').swap16().toString('utf16le');

/**
 * The words that a PDF draws by the codes of its fonts. Which font a word has is not asked: it is read by each that knows
 * all its codes, and as plain letters where it can be. Null: nobody can say what one of them means.
 */
function drawnIn(streams: readonly string[]): string[] | null {
  const fonts = streams
    .filter((s) => s.includes(MEANINGS))
    .map((s) => {
      const pairs = [...s.matchAll(LIST)].flatMap(([list]) => [...list.matchAll(MEANING)]);
      return new Map(pairs.map(([, code = '', means = '']) => [code.toLowerCase(), lettersOf(means)]));
    });
  const byFont = fonts.map((font) => (hex: string): string | null => {
    const letters = (hex.match(/.{1,4}/g) ?? []).map((code) => font.get(code));
    return letters.includes(undefined) ? null : letters.join('');
  });
  const plainly = (hex: string): string | null => {
    const text = hex.length % 2 === 0 ? Buffer.from(hex, 'hex').toString('latin1') : '';
    return ONLY_WORDS.test(text) ? text : null;
  };
  const texts: string[] = [];
  for (const stream of streams.filter((s) => !s.includes(MEANINGS))) {
    const drawn = [...stream.matchAll(DRAWN)].map(([, hex = '']) => hex.toLowerCase());
    const ways = [...byFont, plainly].map((reads) => drawn.map(reads));
    if (drawn.some((_, i) => ways.every((way) => way[i] === null))) return null;
    texts.push(...ways.map((way) => way.filter((text) => text !== null).join(' ')));
  }
  return texts.filter((text) => text !== '');
}

/**
 * A PDF of words, of streams that hold words, and of the letters that these are drawn with, or null. One with a picture is
 * not read.
 */
function pdfIn(b: Buffer): string[] | null {
  const all = b.toString('latin1');
  if (!PDF_HEAD.test(all)) return null;
  const inside: string[] = [];
  const letters: string[] = [];
  const rest = all.replace(PDF_HEAD, '$1').replaceAll(PDF_STREAM, (stream) => {
    if (stream === '') return stream;
    if (ONLY_WORDS.test(stream)) {
      inside.push(stream);
      return '';
    }
    try {
      const text = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1');
      (FONT.some((head) => text.startsWith(head)) ? letters : inside).push(text);
      return '';
    } catch {
      return stream;
    }
  });
  const texts = [rest, ...inside.filter((text) => text !== '')];
  const drawn = texts.every((text) => ONLY_WORDS.test(text)) ? drawnIn(inside) : null;
  if (drawn === null) return null;
  const about = [...rest.matchAll(ABOUT)].map(([, hex = '']) => lettersOf(hex));
  return [...texts, ...drawn, ...about, ...letters.map((font) => runsIn(Buffer.from(font, 'latin1')))];
}

const joined = (all: readonly Words[]): Words => ({
  texts: all.flatMap((w) => w.texts),
  isRead: all.every((w) => w.isRead),
});

/** Every text that lies in these bytes: the whole of a text, and of any other file its runs of letters. */
export function wordsIn(content: Buffer, deep = DEEP): Words {
  if (!content.includes(0)) {
    const text = content.toString('utf8');
    if (Buffer.from(text).equals(content)) return { texts: [text], isRead: true };
  }
  const head = PICTURES.find((p) => content.subarray(0, p.length).equals(p));
  const behind = content.toString('latin1', head?.length);
  if (head !== undefined && ONLY_WORDS.test(behind)) return { texts: [behind], isRead: true };
  const pdf = pdfIn(content);
  if (pdf !== null) return { texts: pdf, isRead: true };
  if (deep > 0) {
    const object = objectIn(content);
    if (object?.isFile === true) return wordsIn(object.body, deep - 1);
    if (object !== null) return { texts: [runsIn(object.body)], isRead: true };
    const zip = membersOf(content);
    if (zip !== null)
      return joined([
        { texts: [runsIn(zip.list)], isRead: true },
        ...zip.members.map((m) => wordsIn(m, deep - 1)),
      ]);
  }
  const { rest, values } = longValuesIn(content);
  const parts = [rest, ...values];
  const inside =
    deep === 0 ? [] : parts.flatMap((p) => [...streamsIn(p)].flatMap((s) => wordsIn(s, deep - 1).texts));
  const isKnown = KINDS.some((k) => content.subarray(0, k.length).equals(k));
  return {
    texts: [...parts.map(runsIn), ...inside],
    isRead: isKnown || isBareJournal(content) || content.every((x) => x === 0),
  };
}

/** Of a sealed file only its head can be read. What stands behind that by chance is nobody's. */
function wordsAt({ path, content }: KeptFile): Words {
  if (!SEALED.test(path) || !content.subarray(0, AGE.length).equals(AGE)) return wordsIn(content);
  const end = content.indexOf('\n---');
  return { texts: [content.toString('latin1', 0, end < 0 ? AGE.length : end)], isRead: true };
}

/** The files of a kept installation as texts that a check can read, or null when it is not whole. */
export function textsOfKeep(packed: Buffer): { path: string; text: string; isRead: boolean }[] | null {
  let files: KeptFile[];
  try {
    files = readKeep(packed);
  } catch {
    return null;
  }
  const all = files.map((f) => ({ path: f.path, ...wordsAt(f) }));
  const ids = [...new Set(all.flatMap((f) => f.texts.flatMap((text) => text.match(ID) ?? [])))];
  // The log of a database holds a page of a long value also when the pages before it stand elsewhere or are gone. An id
  // that is cut by that is still ours when it stands whole somewhere, and its piece is taken out. A page that was used
  // again leaves the middle of one, with something newer over both its ends. The page begins with the number of the next
  // one, and its last byte can be a sign or a letter, which then stands right before the piece.
  const isPiece = (word: string): boolean =>
    ids.some((id) => id.includes(word) || id.includes(word.slice(1)));
  // A moment is cut in the same way, and the letter before its last figures makes an account of them. It is one when it
  // lies within an hour of a moment that stands whole somewhere: whatever was written then names more than one.
  const times = [...new Set(all.flatMap((f) => f.texts.flatMap((text) => text.match(TIME) ?? [])))];
  const isEndOfTime = (word: string): boolean => {
    const end = END_OF_TIME.exec(word)?.[1];
    if (end === undefined) return false;
    return times.some((at) => Math.abs(Number(at.slice(0, -end.length) + end) - Number(at)) <= HOUR_MS);
  };
  const withoutPieces = (text: string): string =>
    text.replace(PIECE_OF_ID, (word) => (isPiece(word) || isEndOfTime(word) ? '' : word));
  return all.map(({ path, texts, isRead }) => ({
    path,
    // Its folders one a line: `data/home/bots` is no folder of somebody's machine.
    text: [path.replaceAll('/', '\n'), ...texts.map(withoutPieces)].join('\n'),
    isRead,
  }));
}
