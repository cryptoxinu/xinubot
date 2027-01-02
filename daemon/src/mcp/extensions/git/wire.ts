import { XinuError } from '../../../errors.ts';
import { PACK_LIMITS } from './pack.ts';

/** How git writes to a server: lines that begin with their length, and three marks without a line. */
export const FLUSH = '0000';
export const NEXT_PART = '0001';
export const lineOf = (text: string): string =>
  `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, '0')}${text}`;

export const strange = (): XinuError =>
  new XinuError('tool_failed', 'the server of the repository did not answer as git does');

/** Of the largest pack that is taken, lines of a thousand bytes. Servers write such of eight thousand and more. */
export const MOST_LINES = 50_000;
/** The lines of an answer. A mark is told by its number, 0 to 2. */
export function* linesIn(body: Buffer): Generator<Buffer | number> {
  let left = MOST_LINES;
  for (let at = 0; at < body.length;) {
    if (left-- === 0) throw strange();
    const head = body.toString('latin1', at, at + 4);
    if (!/^[0-9a-f]{4}$/i.test(head)) throw strange();
    const length = Number.parseInt(head, 16);
    if (length < 3) {
      yield length;
      at += 4;
      continue;
    }
    // One of length 4 holds nothing, and git tells everybody not to send it.
    if (length <= 4 || at + length > body.length) throw strange();
    yield body.subarray(at + 4, at + length);
    at += length;
  }
}
const textOf = (line: Buffer): string => line.toString('utf8').replace(/\n$/, '');

/** Whether the server speaks the second version of the protocol, in which it answers only what it is asked. */
export function requireSpeaks(body: Buffer): void {
  const said = [...linesIn(body)].flatMap((l) => (typeof l === 'number' ? [] : [textOf(l)]));
  if (!said.includes('version 2'))
    throw new XinuError('unsupported', 'the server of the repository is too old for Xinu Bot', {
      reason: 'old_protocol',
    });
  if (said.some((l) => l.startsWith('object-format=') && l !== 'object-format=sha1'))
    throw new XinuError(
      'unsupported',
      'the repository names its commits in a way that Xinu Bot cannot read yet',
    );
}

/** The commit behind each of the names that the server has told. Of a signed tag it is what the tag stands for. */
export function refsIn(body: Buffer): Map<string, string> {
  const refs = new Map<string, string>();
  for (const line of linesIn(body)) {
    if (typeof line === 'number') continue;
    requireNoError(line);
    const [oid = '', name = '', ...more] = textOf(line).split(' ');
    const peeled = more.find((m) => m.startsWith('peeled:'))?.slice('peeled:'.length);
    const commit = peeled ?? oid;
    if (/^[0-9a-f]{40}$/.test(commit)) refs.set(name, commit);
  }
  return refs;
}

/** The branch that the repository shows first, out of an answer that was asked for `symrefs`. */
export function mainIn(body: Buffer): string | null {
  for (const line of linesIn(body)) {
    if (typeof line === 'number') continue;
    const [, name, ...more] = textOf(line).split(' ');
    const target = name === 'HEAD' ? more.find((m) => m.startsWith(TARGET)) : undefined;
    if (target !== undefined) return target.slice(TARGET.length);
  }
  return null;
}
const TARGET = 'symref-target:refs/heads/';

const PACK = 1;
const PROGRESS = 2;
/** Git sends a piece without a byte every few seconds while it makes a pack, so that nobody takes the line for dead. */
export const MOST_EMPTY = 100;
/**
 * The pack in the answer to a `fetch`: behind the line `packfile`, in pieces of which each names its stream. They are moved
 * together where they lie, so that it does not stand in the memory twice: `body` is used up by this.
 */
export function packIn(body: Buffer): Buffer {
  let length = 0;
  for (const piece of piecesIn(body)) {
    // Each has a head before it, so nothing is written over that was not read yet.
    const from = piece.byteOffset - body.byteOffset;
    body.copyWithin(length, from, from + piece.length);
    length += piece.length;
  }
  if (length > PACK_LIMITS.bytes)
    throw new XinuError('invalid_argument', 'the repository pack is larger than 50 MB', { field: 'url' });
  return body.subarray(0, length);
}
function* piecesIn(body: Buffer): Generator<Buffer> {
  let empty = 0;
  let isPack = false;
  for (const line of linesIn(body)) {
    if (typeof line === 'number') {
      // The end of the pack. Nothing that follows it was asked for.
      if (isPack) return;
      continue;
    }
    if (!isPack) {
      requireNoError(line);
      isPack = textOf(line) === 'packfile';
      continue;
    }
    if (line[0] !== PACK && line[0] !== PROGRESS) throw strange();
    if (line.length === 1 && ++empty > MOST_EMPTY) throw strange();
    if (line[0] === PACK && line.length > 1) yield line.subarray(1);
  }
  throw strange();
}
/** What the server says of an error is not told: they are the words of a stranger. */
function requireNoError(line: Buffer): void {
  if (!line.toString('latin1', 0, 4).startsWith('ERR ')) return;
  throw new XinuError('not_found', 'the repository does not give out this commit', { field: 'commit' });
}
