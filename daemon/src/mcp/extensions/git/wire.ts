import { XinuError } from '../../../errors.ts';

/** How git writes to a server: lines that begin with their length, and three marks without a line. */
export const FLUSH = '0000';
export const NEXT_PART = '0001';
export const lineOf = (text: string): string =>
  `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, '0')}${text}`;

export const strange = (): XinuError =>
  new XinuError('tool_failed', 'the server of the repository did not answer as git does');

/** The lines of an answer. A mark is told by its number, 0 to 2. */
export function* linesIn(body: Buffer): Generator<Buffer | number> {
  for (let at = 0; at < body.length;) {
    const head = body.toString('latin1', at, at + 4);
    if (!/^[0-9a-f]{4}$/i.test(head)) throw strange();
    const length = Number.parseInt(head, 16);
    if (length < 3) {
      yield length;
      at += 4;
      continue;
    }
    if (length < 4 || at + length > body.length) throw strange();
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

const PACK = 1;
const PROGRESS = 2;
/** The pack in the answer to a `fetch`: behind the line `packfile`, in pieces of which each names its stream. */
export function packIn(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let isPack = false;
  for (const line of linesIn(body)) {
    if (typeof line === 'number') {
      // The end of the pack. Nothing that follows it was asked for.
      if (isPack) return Buffer.concat(parts);
      continue;
    }
    if (!isPack) {
      requireNoError(line);
      isPack = textOf(line) === 'packfile';
      continue;
    }
    if (line[0] === PACK) parts.push(line.subarray(1));
    else if (line[0] !== PROGRESS) throw strange();
  }
  throw strange();
}
/** What the server says of an error is not told: they are the words of a stranger. */
function requireNoError(line: Buffer): void {
  if (!line.toString('latin1', 0, 4).startsWith('ERR ')) return;
  throw new XinuError('not_found', 'the repository does not give out this commit', { field: 'commit' });
}
