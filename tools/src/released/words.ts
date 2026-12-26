import { gunzipSync, inflateSync } from 'node:zlib';
import { type KeptFile, readKeep } from './xkeep.ts';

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
/** What is sealed looks like chance. Whatever stands in it by chance is nobody's. */
const SEALED_FROM = 4096;
const SEALED_BITS = 7.9;
/** One stream lies in another at most, as a pack of git in a set. */
const DEEP = 2;

function bitsPerByte(b: Buffer): number {
  const counts = new Uint32Array(256);
  for (const x of b) counts[x] = (counts[x] ?? 0) + 1;
  return counts.reduce((sum, n) => (n === 0 ? sum : sum - (n / b.length) * Math.log2(n / b.length)), 0);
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

/** Every text that lies in these bytes: the whole of a text, and of any other file its runs of letters. */
export function textsIn(content: Buffer, deep = DEEP): string[] {
  if (!content.includes(0)) {
    const text = content.toString('utf8');
    if (Buffer.from(text).equals(content)) return [text];
  }
  const inside = deep === 0 ? [] : [...streamsIn(content)].flatMap((s) => textsIn(s, deep - 1));
  if (content.length >= SEALED_FROM && bitsPerByte(content) > SEALED_BITS) return inside;
  const runs = content.toString('latin1').split(NOT_WORDS);
  const words = runs.filter((r) => r.length >= RUN).join('\n');
  return [words.replace(ID_BEFORE_MORE, '$&\n').replace(EXAMPLE_BEFORE_MORE, '$&\n'), ...inside];
}

/** The files of a kept installation as texts that a check can read, or null when it is not whole. */
export function textsOfKeep(packed: Buffer): { path: string; text: string }[] | null {
  let files: KeptFile[];
  try {
    files = readKeep(packed);
  } catch {
    return null;
  }
  // Its folders one a line: `data/home/bots` is no folder of somebody's machine.
  return files.map(({ path, content }) => ({
    path,
    text: [path.replaceAll('/', '\n'), ...textsIn(content)].join('\n'),
  }));
}
