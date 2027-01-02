import { createHash } from 'node:crypto';
import type { MailTarget } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { fileNameAsSent, oneLine } from './as-sent.ts';
import { MARK_LINE, isMessageId } from './headers.ts';

// A mail as it leaves (rule 26): made of what was approved and of nothing else. The text goes as its very bytes, in letters
// that no server on the way changes. No line names this product, a model or a program.

export interface LetterFile {
  name: string;
  mediaType: string;
  data: Uint8Array;
}
export interface Letter {
  from: { address: string; name: string | null };
  to: readonly string[];
  cc: readonly string[];
  /** For a provider that takes the readers out of the mail itself, and leaves this line out of every copy. */
  bcc: readonly string[];
  subject: string;
  /** By which this very send is found again. */
  key: string;
  at: number;
  /** The bytes that were approved. */
  text: Uint8Array;
  files: readonly LetterFile[];
  /** Of the mail that is answered: its own id, and those that stand in its `References`. */
  answers?: { id: string; references: readonly string[] };
}

const MOST_REFERENCES = 20;
const WORD_BYTES = 45;
const MOST_PLAIN = 200;
/** Of a name in a line of a file, in signs of its code. */
const MOST_NAME_LINE = 60;
const PRINTED = /^[\x20-\x7e]*$/;
/** An address as it goes into a line and into a command of a mail server: no sign in it can end either. */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{1,253}$/i;
const wrong = (what: string): XinuError => new XinuError('invalid_argument', what);

export function mustBeAddress(address: string): string {
  if (!ADDRESS.test(address))
    throw new XinuError('invalid_argument', 'this address cannot be written to from here', { address });
  return address;
}
/** What was approved goes as it is or not at all: nothing is cut or cleaned here any more, where nobody sees it. */
function mustBeLine(text: string): string {
  if (oneLine(text) !== text) throw wrong('this cannot stand in one line of a mail');
  return text;
}
/** What looks like a coded word would be read as one, and a longer line is broken by a server on the way. */
const isPlain = (line: string): boolean =>
  PRINTED.test(line) && !line.includes('=?') && line.length <= MOST_PLAIN;
/** `=?utf-8?B?…?=`, in words that are short enough for one line, and never cut inside of a letter. */
export function codedLine(text: string): string {
  const line = mustBeLine(text);
  if (isPlain(line)) return line;
  const words: string[] = [];
  let now = '';
  for (const letter of line) {
    if (Buffer.byteLength(now + letter) > WORD_BYTES) {
      words.push(now);
      now = '';
    }
    now += letter;
  }
  words.push(now);
  return words.map((w) => `=?utf-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}
function namedAs({ address, name }: Letter['from']): string {
  mustBeAddress(address);
  const line = name === null ? '' : mustBeLine(name);
  if (line === '') return address;
  return `${isPlain(line) ? `"${line.replaceAll(/["\\]/g, '\\$&')}"` : codedLine(line)} <${address}>`;
}
/** Several in one line are broken after each, so that no line gets too long for a server. */
const listed = (all: readonly string[]): string => all.map(mustBeAddress).join(',\r\n ');

/** The first half of the `Message-ID`: the key itself, or a short name for one with other signs in it. */
export const markOf = (key: string): string =>
  /^[A-Za-z0-9_-]{8,64}$/.test(key) ? key : createHash('sha256').update(key).digest('hex').slice(0, 40);
export const messageIdOf = (key: string, address: string): string =>
  `${markOf(key)}@${address.slice(address.lastIndexOf('@') + 1)}`;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dateLine(at: number): string {
  const d = new Date(at);
  const time = d.toISOString().slice('YYYY-MM-DDT'.length, 'YYYY-MM-DDTHH:MM:SS'.length);
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${time} +0000`;
}
const inLines = (data: Uint8Array): string =>
  Buffer.from(data)
    .toString('base64')
    .replaceAll(/.{76}(?=.)/g, '$&\r\n');
/**
 * `References` of the answered mail and that mail itself. Of a very long thread the first one and the last ones. An id that
 * does not fit is a stranger's own making and is left out.
 */
function threadLines({ id, references }: NonNullable<Letter['answers']>): string[] {
  if (!isMessageId(id)) return [];
  const all = [...new Set([...references.filter(isMessageId), id])];
  const some = all.length <= MOST_REFERENCES ? all : [...all.slice(0, 1), ...all.slice(1 - MOST_REFERENCES)];
  return [`In-Reply-To: <${id}>`, `References: ${some.map((r) => `<${r}>`).join('\r\n ')}`];
}

const TYPE = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,100}$/i;
/** A letter of a name in the code of an address, whole. */
const codedLetter = (letter: string): string =>
  encodeURIComponent(letter).replaceAll(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** The name in its own letters: in one piece, or in numbered ones (RFC 2231) when a line would get too long for a server. */
function codedName(name: string): string {
  const pieces = [''];
  for (const letter of name) {
    const coded = codedLetter(letter);
    const last = pieces.length - 1;
    if ((pieces[last] ?? '').length + coded.length > MOST_NAME_LINE) pieces.push(coded);
    else pieces[last] += coded;
  }
  const whole = pieces.join('');
  if (whole.length <= MOST_PLAIN) return `filename*=utf-8''${whole}`;
  return pieces.map((p, i) => `filename*${i}*=${i === 0 ? "utf-8''" : ''}${p}`).join(';\r\n ');
}
function filePart(f: LetterFile): string {
  if (fileNameAsSent(f.name) !== f.name) throw wrong('a file cannot go under this name');
  const plain = f.name.replaceAll(/[^\x20-\x7e]|["\\]/g, '_');
  // The second form has the name in its own letters; an older program reads the first.
  return [
    `Content-Type: ${TYPE.test(f.mediaType) ? f.mediaType : 'application/octet-stream'}`,
    `Content-Disposition: attachment; filename="${plain}";\r\n ${codedName(f.name)}`,
    'Content-Transfer-Encoding: base64',
    '',
    inLines(f.data),
  ].join('\r\n');
}

/** What is not known before a mail is written: its lines about the thread, and those that every mail has. */
const ROOM_FOR_LINES = 8 * 1024;
const ROOM_FOR_FILE = 400;
/**
 * How many bytes `writtenOut` gives at most for a mail to this target, by the sizes that stand in it, before a file of it is read, so that the owner hears
 * that it is too large before they say yes. It is a few thousand more than it will be, and never less.
 */
export function bytesOut(target: MailTarget, text: Uint8Array = new Uint8Array()): number {
  const coded = (bytes: number): number => {
    const letters = 4 * Math.ceil(bytes / 3);
    return letters + 2 * Math.floor(letters / 76);
  };
  const people = [...target.to, ...target.cc, ...target.bcc].reduce((n, to) => n + to.length + 4, 0);
  // Of a name each byte takes three signs at most, and beside it stands a plain one.
  const files = target.attachments.map(
    (f) => coded(f.size ?? 0) + 4 * Buffer.byteLength(f.name) + ROOM_FOR_FILE,
  );
  const lines = ROOM_FOR_LINES + people + 2 * Buffer.byteLength(target.subject);
  return files.reduce((n, size) => n + size, lines + coded(text.length));
}

/**
 * Text as it goes out on a line. One byte is all that a letter gets there, and one that needs two would arrive as another:
 * `č` as the end of the line. So whatever is made here is of plain letters alone, or nothing goes.
 */
export function onTheLine(text: string): Buffer {
  // One sign that may not be there is looked for: a pattern over the whole gives up at a file of some megabytes.
  if (/[^\x20-\x7e\r\n]|\r(?!\n)|(?<!\r)\n/.test(text)) throw new Error('not all of this is plain letters');
  return Buffer.from(text, 'latin1');
}

/**
 * The whole mail. The same letter gives the same bytes, however often it is made. `leavesOutBcc`: for a server that is told
 * by itself who gets it. `isMarked`: with the key in a line of its own, for a service that may write another `Message-ID`.
 */
export function writtenOut(l: Letter, how: { leavesOutBcc?: boolean; isMarked?: boolean } = {}): Buffer {
  if (l.to.length + l.cc.length + l.bcc.length === 0) throw wrong('nobody would get this mail');
  const text = [
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    inLines(l.text),
  ].join('\r\n');
  const head = [
    `From: ${namedAs(l.from)}`,
    ...(l.to.length === 0 ? [] : [`To: ${listed(l.to)}`]),
    ...(l.cc.length === 0 ? [] : [`Cc: ${listed(l.cc)}`]),
    ...(l.bcc.length === 0 || how.leavesOutBcc === true ? [] : [`Bcc: ${listed(l.bcc)}`]),
    `Subject: ${codedLine(l.subject)}`,
    `Date: ${dateLine(l.at)}`,
    `Message-ID: <${messageIdOf(l.key, l.from.address)}>`,
    ...(how.isMarked === true ? [`${MARK_LINE}: ${markOf(l.key)}`] : []),
    ...(l.answers === undefined ? [] : threadLines(l.answers)),
    'MIME-Version: 1.0',
  ].join('\r\n');
  if (l.files.length === 0) return onTheLine(`${head}\r\n${text}\r\n`);
  // Nothing in letters of Base64 holds two dashes and a sign of equality.
  const border = `=_${markOf(l.key)}`;
  const parts = [text, ...l.files.map(filePart)].map((p) => `--${border}\r\n${p}\r\n`);
  return onTheLine(
    `${head}\r\nContent-Type: multipart/mixed; boundary="${border}"\r\n\r\n${parts.join('')}--${border}--\r\n`,
  );
}
