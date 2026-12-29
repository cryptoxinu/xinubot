import { inflateSync } from 'node:zlib';
import { type Library, library, loaded } from './library.ts';
import { type Target, hitsIn, targetOf } from './targets.ts';

/** What a file holds beside what its pages show: what was seen, and why more of it could not be looked into. */
export interface Beside {
  hidden: string[];
  unclear: string[];
}

const MB = 1024 * 1024;
/** Unpacked: one part, and all of a file together. Letters need no more, and a trap would. */
const [ONE, ALL] = [64 * MB, 400 * MB];
/** So much of a text is searched at once, and so much of it again with the next piece, as a word may lie across. */
const [PIECE, AGAIN] = [MB, 2_000];
/** Of a picture: what stands before its dots, or in front of what else its format holds, and what may stand behind them. */
const [HEAD, TAIL] = [256 * 1024, 4_096];
const IS_PICTURE = /\/Subtype\s*\/Image\b/;
const IS_FONT = /\/Length1\b|\/Subtype\s*\/(?:Type1C|CIDFontType0C|OpenType)\b/;
/** So many signs in a row are no chance any more. */
const BY_CHANCE = 5;
/** An inline picture: its dots stand among the steps of a page, where no reader gets at them. */
const INLINE = /(?:^|\s)BI\s(?=[\s\S]{0,1000}?\/(?:W|Width)\b)[\s\S]{0,1000}?\sID\s/;

const PART = 'a part of it cannot be unpacked';
const LAYERS = 'it has layers';

/**
 * What a PDF that somebody else's program has made still holds beside what its pages show (rule 29): a target in its
 * information, in a script or in an earlier state, and files that nobody has looked into. It takes no word of any reader,
 * and goes through the bytes and everything packed in them.
 */
export async function besidePages(bytes: Buffer, gone: readonly string[]): Promise<Beside> {
  const targets = gone.map(targetOf);
  const [hidden, unclear] = [new Set<string>(), new Set<string>()];
  const out = { hidden, unclear };
  // A name of two letters stands by chance in the numbers of any font.
  const long = targets.filter((t) => t.forms.every((form) => form.length >= BY_CHANCE));
  const look = (part: Buffer, isOfLetters = true): void => {
    const all = isOfLetters ? targets : long;
    for (let from = 0; from < part.length; from += PIECE - AGAIN)
      lookAt(part.subarray(from, from + PIECE), all, out);
  };
  let room = ALL;
  const unpacked = (packed: Buffer): Buffer | null => {
    try {
      const plain = inflateSync(packed, { maxOutputLength: Math.min(ONE, room) });
      room -= plain.length;
      return plain;
    } catch {
      return null;
    }
  };
  const isFast = bytes.toString('latin1', 0, 2_048).includes('/Linearized');
  if (endsIn(bytes) > (isFast ? 2 : 1)) hidden.add('it holds an earlier state of the file');

  let from = 0;
  for (;;) {
    const start = bytes.indexOf('stream', from);
    const at = start + 6 + (bytes[start + 6] === 13 ? 2 : 1);
    const end = start < 0 ? -1 : bytes.indexOf('endstream', at);
    if (end < 0) break;
    look(bytes.subarray(from, start));
    const head = bytes.toString('latin1', Math.max(from, start - 4_000), start);
    const own = plainNames(head.slice(head.lastIndexOf(' obj')));
    from = end + 9;
    const packed = bytes.subarray(at, end);
    if (IS_PICTURE.test(own)) {
      look(packed.subarray(0, headOf(packed, own)), false);
      look(packed.subarray(-TAIL), false);
      continue;
    }
    if (!/\/Filter\b/.test(own)) {
      look(packed, !IS_FONT.test(own));
      continue;
    }
    const isPlain = /\/Filter\s*(?:\/FlateDecode\b|\[\s*\/FlateDecode\s*\])/.test(own);
    // A list of places in the file is written with a step before it, and holds numbers alone.
    const isStepped = /\/Predictor\s+(?!1\b)\d/.test(own) && !/\/Type\s*\/XRef\b/.test(own);
    const plain = isPlain && !isStepped ? unpacked(packed) : null;
    if (plain === null) unclear.add(PART);
    else look(plain, !IS_FONT.test(own));
    if (room <= 0) break;
  }
  if (room <= 0) unclear.add('it holds more than can be looked through');
  look(bytes.subarray(from));
  for (const why of await overPages(bytes)) unclear.add(why);
  return { hidden: [...hidden], unclear: [...unclear] };
}

/** A photo may have remarks in front of its dots. Dots that are packed otherwise have none. */
function headOf(packed: Buffer, own: string): number {
  if (/\/JPXDecode\b/.test(own)) return HEAD;
  if (!/\/DCTDecode\b/.test(own)) return 0;
  const dots = packed.indexOf(Buffer.from([0xff, 0xda]));
  return dots < 0 ? HEAD : dots;
}

function endsIn(bytes: Buffer): number {
  let count = 0;
  for (let i = bytes.indexOf('startxref'); i >= 0; i = bytes.indexOf('startxref', i + 9))
    if (/^startxref\s+\d+\s+%%EOF/.test(bytes.toString('latin1', i, i + 60))) count += 1;
  return count;
}

/** A name may be written with the numbers of its letters. */
const plainNames = (text: string): string =>
  text.replaceAll(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

function lookAt(
  part: Buffer,
  targets: readonly Target[],
  out: { hidden: Set<string>; unclear: Set<string> },
): void {
  const text = part.toString('latin1');
  const names = plainNames(text);
  if (/\/EmbeddedFiles?\b|\/Filespec\b/.test(names)) out.hidden.add('it has an attachment');
  if (/\/JavaScript\b|\/XFA\b/.test(names)) out.hidden.add('it has a script or an older form');
  if (/\/OCProperties\b|\/OCGs?\b/.test(names)) out.unclear.add(LAYERS);
  if (INLINE.test(text)) out.unclear.add('a picture stands among the steps of a page');
  if (targets.length > 0 && textsOf(part, text).some((t) => hitsIn(t, targets).length > 0))
    out.hidden.add('it stands in a hidden part');
}

/** The same bytes in the ways in which a PDF writes a text: as letters, in two bytes each, and as pairs of figures. */
function textsOf(part: Buffer, text: string): string[] {
  const wide = (b: Buffer): string =>
    Buffer.from(b.subarray(0, b.length & ~1))
      .swap16()
      .toString('utf16le');
  const hex = [...text.matchAll(/<([0-9A-Fa-f\s]{8,})>/g)].map((m) =>
    Buffer.from((m[1] ?? '').replaceAll(/\s/g, ''), 'hex'),
  );
  // Only what has a mark before a sign reads otherwise than the bytes themselves.
  const strings = [...text.matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)/g)].flatMap(([, own = '']) =>
    own.includes('\\') || own.startsWith('\xfe\xff') ? [Buffer.from(unmarked(own), 'latin1')] : [],
  );
  const pieces = [...hex, ...strings];
  return [
    part.toString('utf8'),
    text,
    pieces.map((b) => b.toString('latin1')).join('\n'),
    pieces.map(wide).join('\n'),
  ];
}
const unmarked = (text: string): string =>
  text.replaceAll(/\\(?:([0-7]{1,3})|\r?\n|([\s\S]))/g, (_, octal?: string, sign?: string) =>
    octal === undefined ? (sign ?? '') : String.fromCharCode(parseInt(octal, 8) & 0xff),
  );

/** Remarks, stamps and fields lie over a page, and what is under them or in them shows on no picture of it. */
async function overPages(bytes: Buffer): Promise<string[]> {
  const l = await library();
  try {
    const pdf = await loaded(l, bytes, false);
    const pages = pdf.getPages().flatMap((page, i) => (isBare(l, page) ? [] : [i + 1]));
    return pages.length === 0
      ? []
      : [
          `remarks, stamps or fields lie over ${pages.length === 1 ? 'page' : 'pages'} ${pages.slice(0, 10).join(', ')}`,
        ];
  } catch {
    // The library also throws faults of its own where a file is not whole. None of them says that it is good.
    return ['its parts cannot be followed'];
  }
}
/** A link that shows nothing covers nothing. */
function isBare(
  l: Library,
  page: ReturnType<Awaited<ReturnType<typeof loaded>>['getPages']>[number],
): boolean {
  const all = page.node.Annots();
  return (all?.asArray() ?? []).every((_, i) => {
    const one = all?.lookup(i);
    return (
      one instanceof l.PDFDict &&
      String(one.lookup(l.PDFName.of('Subtype'))) === '/Link' &&
      one.get(l.PDFName.of('AP')) === undefined
    );
  });
}
