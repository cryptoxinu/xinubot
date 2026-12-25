import { othersFirst } from '../clock.ts';

/** So much is cleaned at once. Nobody else is answered meanwhile. */
const SLICE = 250_000;
/** So much on both sides of a cut shows whether something stands across it. No key and no line of a header is as long. */
const AROUND = 10_000;
const TRIES = 10;
/** So many slices at most go as one. */
const MOST = 3;
const REST = '[The rest of this line is left out.]';
/** The redactor takes out all between these two, and without the second one all that follows. */
const BLOCK =
  /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----)([\s\S]*?)(-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** What `clean` makes of the text, a slice at a time, so that others have their turn between two of them. */
export async function cleanLong(given: string, clean: (text: string) => string): Promise<string> {
  if (given.length <= 2 * SLICE) return clean(given);
  // With a long one inside there would be no place to cut.
  const text = given.replaceAll(BLOCK, (whole, begin: string, inside: string, end: string) =>
    inside.length > AROUND / 2 ? begin + end : whole,
  );
  const parts: string[] = [];
  for (let from = 0; from < text.length;) {
    const { to, next } = await cutAfter(text, from, clean);
    parts.push(clean(text.slice(from, to)));
    if (next > to) parts.push(REST);
    from = next;
    await othersFirst();
  }
  return parts.join('');
}

/**
 * The end of the next slice, and where the one after it begins: a place at which the two sides give apart what they give
 * together. Where there is none, such as in one endless line of cookies, the redactor takes out all to the end of the
 * line, and so does this.
 */
async function cutAfter(
  text: string,
  from: number,
  clean: (text: string) => string,
): Promise<{ to: number; next: number }> {
  let at = from;
  for (let slices = 1; slices <= MOST; slices += 1) {
    at = Math.max(at, from + slices * SLICE);
    for (let n = 0; n < TRIES; n += 1) {
      at = placeAfter(text, at, n < TRIES / 2);
      if (at >= text.length) return { to: text.length, next: text.length };
      const [before, after] = [text.slice(Math.max(from, at - AROUND), at), text.slice(at, at + AROUND)];
      if (clean(before + after) === clean(before) + clean(after)) return { to: at, next: at };
      await othersFirst();
    }
  }
  return { to: at, next: lineAfter(text, at) };
}
/** Where the next line ends, and not inside of a block: its beginning would be gone, and the rest is no key by itself. */
function lineAfter(text: string, at: number): number {
  for (let from = at; ;) {
    const line = text.indexOf('\n', from);
    if (line < 0) return text.length;
    const before = text.slice(Math.max(0, line - AROUND), line);
    if (before.lastIndexOf('-----BEGIN ') <= before.lastIndexOf('-----END ')) return line;
    const end = text.indexOf('-----END ', line);
    if (end < 0) return text.length;
    from = end + 1;
  }
}
/** After the next end of a line, else after the next blank, else right there. */
function placeAfter(text: string, at: number, mayBeLine: boolean): number {
  const line = mayBeLine ? text.indexOf('\n', at) : -1;
  if (line >= 0 && line - at < SLICE) return line + 1;
  const blank = /\s/.exec(text.slice(at, at + AROUND));
  if (blank !== null) return at + blank.index + 1;
  // Not between the two halves of a sign.
  const isHalf = (text.charCodeAt(at) & 0xfc00) === 0xdc00;
  return at + (isHalf ? 2 : 1);
}
