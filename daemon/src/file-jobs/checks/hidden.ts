import { promisify } from 'node:util';
import { inflate } from 'node:zlib';
import { othersFirst } from '../../clock.ts';
import { type Target, hitsIn } from './targets.ts';

/** Unpacked: one stream, and all of a file together. A picture of a page needs no more, and a trap would. */
const [ONE, ALL] = [64 * 1024 * 1024, 512 * 1024 * 1024];
const unpack = promisify(inflate) as (b: Buffer, o: { maxOutputLength: number }) => Promise<Buffer>;
/** Dots hold no words, and a search through them takes seconds a page. */
const IS_PICTURE = /\/Subtype\s*\/Image\b/;

/**
 * What a PDF that somebody else's program has made still holds beside what its pages show (rule 29): a target in its
 * information, in a script or in an earlier state, and files that nobody has looked into. It takes no word of any reader,
 * and goes through the bytes and everything packed in them. Empty: nothing was found.
 */
export async function hiddenIn(bytes: Buffer, targets: readonly Target[]): Promise<string[]> {
  const out = new Set<string>();
  let room = ALL;
  const look = (part: Buffer): void => {
    const text = part.toString('latin1');
    if (/\/EmbeddedFiles?\b|\/Filespec\b/.test(text)) out.add('it has an attachment');
    if (/\/JavaScript\b|\/XFA\b/.test(text)) out.add('it has a script or an older form');
    if (textsOf(part, text).some((t) => hitsIn(t, targets).length > 0)) out.add('it stands in a hidden part');
  };
  const isFast = /\/Linearized\b/.test(bytes.toString('latin1', 0, 2_048));
  const ends = [...bytes.toString('latin1').matchAll(/startxref\s+\d+\s+%%EOF/g)].length;
  if (ends > (isFast ? 2 : 1)) out.add('it holds an earlier state of the file');
  let from = 0;
  for (;;) {
    const start = bytes.indexOf('stream', from);
    if (start < 0) break;
    const head = bytes.toString('latin1', Math.max(from, start - 2_000), start);
    look(bytes.subarray(from, start));
    const at = start + 6 + (bytes[start + 6] === 13 ? 2 : 1);
    const end = bytes.indexOf('endstream', at);
    if (end < 0) break;
    from = end + 9;
    const own = head.slice(head.lastIndexOf(' obj'));
    if (IS_PICTURE.test(own)) continue;
    const packed = bytes.subarray(at, end);
    const plain = await unpack(packed, { maxOutputLength: Math.min(ONE, room) }).catch(() => null);
    if (plain === null && /\/Filter\b/.test(own)) out.add('a part of it cannot be read');
    room -= plain?.length ?? 0;
    if (room <= 0) return ['it holds more than can be looked through'];
    look(plain ?? packed);
    await othersFirst();
  }
  look(bytes.subarray(from));
  return [...out];
}

/** The same bytes in the ways in which a PDF writes a text: as letters, in two bytes each, and as pairs of figures. */
function textsOf(part: Buffer, text: string): string[] {
  const wide = (b: Buffer): string =>
    b
      .subarray(0, b.length & ~1)
      .swap16()
      .toString('utf16le');
  const hex = [...text.matchAll(/<([0-9A-Fa-f\s]{8,})>/g)].map((m) =>
    Buffer.from((m[1] ?? '').replaceAll(/\s/g, ''), 'hex'),
  );
  const strings = [...text.matchAll(/\(\xfe\xff((?:\\[\s\S]|[^\\)])*)\)/g)].map((m) =>
    Buffer.from((m[1] ?? '').replaceAll(/\\([\s\S])/g, '$1'), 'latin1'),
  );
  return [
    part.toString('utf8'),
    ...[...hex, ...strings].flatMap((b) => [b.toString('latin1'), wide(Buffer.from(b))]),
  ];
}
