import { visible } from '../../web/fetch/visible.ts';
import { domainOf, parseHandle } from '../shared/handles.ts';
import { fileName, subjectAsSent } from './as-sent.ts';
import type { Linked, Named, Proof } from './types.ts';

// What stands above a mail. A stranger writes most of it, so each part is read by its own rules and nothing is guessed.

export interface HeaderLine {
  name: string;
  value: string;
}
const MOST_NAME = 200;
const MOST_PEOPLE = 500;
/** So much of one line is read. A list of people of this length is no letter. */
const MOST_LINE = 200_000;

/** The values of all lines of this name, from the top. */
export const valuesOf = (lines: readonly HeaderLine[], name: string): string[] =>
  lines.filter((l) => l.name.toLowerCase() === name).map((l) => l.value.slice(0, MOST_LINE));

/** Text of these bytes in the encoding that was named, or in the one that they plainly have. */
export function decodedAs(bytes: Uint8Array, charset: string | undefined): string {
  // ISO-2022-JP and its like are plain letters with escapes, so they would pass for UTF-8.
  if (!bytes.includes(0x1b)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Another encoding then.
    }
  }
  for (const label of [charset, 'windows-1252']) {
    if (label === undefined) continue;
    try {
      return new TextDecoder(label.trim().replaceAll(/^["']|["']$/g, '')).decode(bytes);
    } catch {
      // No encoding that is known here, as UTF-7.
    }
  }
  return new TextDecoder().decode(bytes);
}

/** Whether these bytes are text in this encoding or in UTF-8, each of them. */
export const isText = (bytes: Uint8Array, charset: string | undefined): boolean =>
  ['utf-8', charset].some((label) => {
    if (label === undefined) return false;
    try {
      new TextDecoder(label, { fatal: true }).decode(bytes);
      return true;
    } catch {
      return false;
    }
  });

const WORD = /=\?([\w.:-]{1,60})(?:\*[\w-]{1,20})?\?([bq])\?([^?\s]{0,2000})\?=/gi;
/** `=?utf-8?B?…?=` and its like (RFC 2047). Two in a row are one text, and a letter may be cut between them. */
export function decodedWords(value: string): string {
  if (!value.includes('=?')) return value;
  const joined = value.replaceAll(/(\?=)[\s]+(=\?[\w.:*-]{1,80}\?[bq]\?)/gi, '$1$2');
  let run: { charset: string; bytes: Buffer[] } | null = null;
  let [out, end] = ['', 0];
  const close = (): void => {
    if (run !== null) out += decodedAs(Buffer.concat(run.bytes), run.charset);
    run = null;
  };
  for (const m of joined.matchAll(WORD)) {
    const [whole, charset = '', how = '', data = ''] = m;
    if (m.index > end || run?.charset !== charset.toLowerCase()) close();
    out += joined.slice(end, m.index);
    run ??= { charset: charset.toLowerCase(), bytes: [] };
    run.bytes.push(how.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : quotedPrintable(data));
    end = m.index + whole.length;
  }
  close();
  return out + joined.slice(end);
}
function quotedPrintable(data: string): Buffer {
  const text = data
    .replaceAll('_', ' ')
    .replaceAll(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  return Buffer.from(text, 'latin1');
}

/** One line as people read it: without signs that nobody sees, and never longer than a line is. */
export const lineOf = (s: string, most: number): string => {
  const line = visible(s)
    .replaceAll(/[\p{Cc}\s]+/gu, ' ')
    .trim();
  // Counted in whole letters, as the contract does and as the name of a file goes out. Some need two places.
  return [...line.slice(0, 2 * most)].slice(0, most).join('').trimEnd();
};
/** A line that was folded on its way has no space more. */
const unfolded = (s: string): string => s.replaceAll(/\r?\n(?=[ \t])/g, '');
/** Of a line of the mail itself, as it stands there. */
export const subjectOf = (raw: string): string => givenSubject(decodedWords(raw));
export const nameOf = (raw: string): string | null => givenName(decodedWords(raw));
/** From a service that has read the line already. What looks like a coded word in it is what somebody has typed. */
export const givenSubject = (text: string): string => subjectAsSent(unfolded(text));
export const givenName = (text: string): string | null => {
  const name = lineOf(text, MOST_NAME);
  return name === '' ? null : name;
};

/**
 * Whether a part is a picture that stands in the text: it says so, or the page of the mail shows it. Programs that write
 * mails mark the picture of a signature in either way.
 */
export function isInlinePicture(
  p: { type: string; disposition: string; contentId: string },
  html: string | null,
): boolean {
  if (!p.type.startsWith('image/')) return false;
  const id = p.contentId.trim().replace(/^<|>$/g, '').toLowerCase();
  return p.disposition === 'inline' || (id !== '' && html?.toLowerCase().includes(`cid:${id}`) === true);
}
/** The name that a stranger has given to a file, by the rule for those that go out. */
export const fileNameOf = (name: string): string => fileName(unfolded(name));

/**
 * The people of a line, by its marks alone: what stands in quotes, in brackets or in an encoded name never becomes an
 * address, for `"boss@work.example" <stranger@else.example>` is from the stranger.
 */
export function peopleIn(value: string): Named[] {
  const out: Named[] = [];
  let [words, address, isQuoted] = ['', null as string | null, false];
  let at = 0;
  const push = (): void => {
    const handle = address === null && isQuoted ? null : parseHandle('email', address ?? words);
    const name = address === null ? null : nameOf(words);
    if (handle !== null && out.length < MOST_PEOPLE) out.push({ handle, name });
    [words, address, isQuoted] = ['', null, false];
  };
  const text = value.slice(0, MOST_LINE);
  while (at < text.length) {
    const c = text[at];
    if (c === '"') {
      const [inside, next] = quotedAt(text, at);
      words += inside;
      isQuoted = true;
      at = next;
    } else if (c === '(') at = commentEnd(text, at);
    else if (c === '<') {
      const end = text.indexOf('>', at);
      if (end < 0) break;
      // `<@relay.example:ann@example.com>`: a way that nobody goes any more.
      address = text.slice(at + 1, end).replace(/^@[^:]*:/, '');
      at = end + 1;
    } else if (c === ',' || c === ';') {
      push();
      at += 1;
    } else if (c === ':' && address === null) {
      // The name of a group stands before it.
      words = '';
      at += 1;
    } else {
      words += c;
      at += 1;
    }
  }
  push();
  return out;
}
function quotedAt(text: string, from: number): [string, number] {
  let inside = '';
  let at = from + 1;
  for (; at < text.length && text[at] !== '"'; at += 1) {
    if (text[at] === '\\') at += 1;
    inside += text[at] ?? '';
  }
  return [inside, at + 1];
}
function commentEnd(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '(') depth += 1;
    else if (text[at] === ')' && --depth === 0) return at + 1;
  }
  return text.length;
}
/** Without comments and texts in quotes, in which a sender can write `dmarc=pass`. */
function bare(value: string): string {
  let out = '';
  for (let at = 0; at < value.length;) {
    if (value[at] === '"') at = quotedAt(value, at)[1];
    else if (value[at] === '(') at = commentEnd(value, at);
    else out += value[at++] ?? '';
  }
  return out;
}

/** Google writes its name in front of what it found, and takes away a line of a sender that has it. */
export const saidByGoogle = (lines: readonly HeaderLine[]): string | undefined =>
  valuesOf(lines, 'authentication-results').find((v) => /^mx\.google\.com\s*;/i.test(v.trimStart()));

const AT_MICROSOFT = /\.(?:outlook|office365|exchangelabs)\.com$/i;
/** The servers that take mail in from outside. */
const DOOR = /\.protection\.outlook\.com$/i;
/**
 * Microsoft writes no name in front, so a sender can write the same line. Its own stands above the line of the server that
 * took the mail in, as each server adds its lines on top; from there on down everything is the sender's.
 */
export function saidByMicrosoft(lines: readonly HeaderLine[]): string | undefined {
  for (const { name, value } of lines) {
    if (/^authentication-results$/i.test(name)) return value.slice(0, MOST_LINE);
    if (!/^received$/i.test(name)) continue;
    // "from … by …", and the name behind "from" is what the other side says of itself.
    const by = /^\s*(?:from\s+\S+\s+)?by\s+([^\s;]+)/i.exec(bare(value.slice(0, MOST_LINE)))?.[1] ?? '';
    if (DOOR.test(by) || !AT_MICROSOFT.test(by)) return undefined;
  }
  return undefined;
}

/** What a server found, each on its own, in small letters. */
export const findingsIn = (line: string): string[] =>
  bare(line)
    .split(';')
    .map((p) => p.trim().toLowerCase());
/** Of whom or what a finding is, as `header\.d`. */
export const foundIn = (part: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}=@?([^\\s;]+)`).exec(part)?.[1];

/** Whether a signature of `by` speaks for `domain`: it is of that very one, or of one above it. */
export const signsFor = (by: string, domain: string): boolean =>
  by.includes('.') && (domain === by || domain.endsWith(`.${by}`));

/**
 * Whether the server that took the mail in found it to be of the domain in its From line: a pass of DMARC, or a signature of
 * that very domain (rule 11). `says` finds the one line that this server wrote: whatever else is there came in with the
 * mail.
 */
export function provedBy(
  lines: readonly HeaderLine[],
  from: Named | null,
  says: (lines: readonly HeaderLine[]) => string | undefined,
): Proof {
  if (from === null || valuesOf(lines, 'from').length > 1) return 'fail';
  const domain = domainOf(from.handle.value);
  const line = says(lines);
  if (line === undefined) return 'none';
  const parts = findingsIn(line);
  const of = (method: string): string[] => parts.filter((p) => p.startsWith(`${method}=`));
  const [dmarc, ...more] = of('dmarc');
  // Two answers to one question: somebody has added one.
  if (more.length > 0) return 'fail';
  if (dmarc !== undefined && /^dmarc=pass\b/.test(dmarc))
    return foundIn(dmarc, 'header\\.from') === domain ? 'pass' : 'fail';
  if (dmarc !== undefined && /^dmarc=(?:fail|permerror)\b/.test(dmarc)) return 'fail';
  const isSigned = of('dkim').some((p) => {
    if (!/^dkim=pass\b/.test(p)) return false;
    const by = foundIn(p, 'header\\.d') ?? foundIn(p, 'header\\.i')?.split('@').at(-1);
    return by !== undefined && signsFor(by, domain);
  });
  return isSigned ? 'pass' : 'none';
}

/**
 * The same where nobody knows which line its own server writes. A sender can write one that says "pass", so nobody is
 * proved by it. That the check failed is said by the uppermost one or by nobody, and without one nothing is known.
 */
export function disprovedIn(lines: readonly HeaderLine[], from: Named | null): Exclude<Proof, 'pass'> {
  if (valuesOf(lines, 'from').length > 1) return 'fail';
  if (from === null) return 'none';
  const [line = ''] = valuesOf(lines, 'authentication-results');
  const isFailed = findingsIn(line.slice(0, MOST_LINE)).some((p) => {
    const of = foundIn(p, 'header\\.from');
    return /^dmarc=fail\b/.test(p) && (of === undefined || of === domainOf(from.handle.value));
  });
  return isFailed ? 'fail' : 'none';
}

const NOBODY =
  /^(?:no-?reply|do-?not-?reply|noreply|mailer-daemon|postmaster|bounces?|notifications?)(?:[+._-]|@)/i;
/** Written by a program or sent through a list. */
export function isAutomatic(lines: readonly HeaderLine[], from: Named | null): boolean {
  const has = (name: string, value = /./): boolean => valuesOf(lines, name).some((v) => value.test(v.trim()));
  return (
    has('auto-submitted', /^(?!no\b)./i) ||
    has('precedence', /^(?:bulk|list|junk|auto_reply)\b/i) ||
    ['list-id', 'list-unsubscribe', 'x-autoreply', 'x-autorespond'].some((n) => has(n)) ||
    isNobody(from)
  );
}
/** An address at which no person reads: that of a list, a program or a report. */
export const isNobody = (p: Named | null): boolean =>
  p !== null &&
  (NOBODY.test(p.handle.value) ||
    /@(?:[\w-]+\.)*(?:googlegroups\.com|lists?\.[\w.-]+|reply\.[\w.-]+)$/i.test(p.handle.value));
/** The lines that are asked for of a mail whose text is not read. */
export const HEAD_LINES = [
  ...(['From', 'To', 'Cc', 'Reply-To', 'Subject', 'Content-Type', 'Auto-Submitted', 'Precedence'] as const),
  ...(['List-Id', 'List-Unsubscribe', 'X-Autoreply', 'Authentication-Results'] as const),
] as const;

/**
 * What a mail program writes between two brackets, and nothing that could be read as more than that: plain letters alone,
 * because each of them is one byte when it goes out again.
 */
export const MESSAGE_ID = /<([!#-;=?-[\]-~]{1,250})>/g;
export const isMessageId = (id: string): boolean => /^[!#-;=?-[\]-~]{1,250}$/.test(id);
export const idsIn = (lines: readonly HeaderLine[], name: string): string[] =>
  valuesOf(lines, name).flatMap((v) => [...v.matchAll(MESSAGE_ID)].map((m) => m[1] ?? ''));
/** Of our own, beside the `Message-ID`, for a service that writes another one in its place. */
export const MARK_LINE = 'X-Action-Ref';
export const LINK_LINES = ['Message-ID', 'References', 'In-Reply-To'] as const;
/** By which an answer is bound to this mail (RFC 5322, 3.6.4). */
export function linkedBy(lines: readonly HeaderLine[]): Linked {
  const [id = null] = idsIn(lines, 'message-id');
  const all = idsIn(lines, 'references');
  return { id, references: all.length > 0 ? all : idsIn(lines, 'in-reply-to').slice(0, 1) };
}
/** Whether it is the very mail that was sent with this mark. Nothing else of a mail is evidence of that (R-131). */
export const isMarked = (lines: readonly HeaderLine[], mark: string): boolean =>
  idsIn(lines, 'message-id').some((id) => id.startsWith(`${mark}@`)) ||
  valuesOf(lines, MARK_LINE.toLowerCase()).some((v) => v.trim() === mark);
