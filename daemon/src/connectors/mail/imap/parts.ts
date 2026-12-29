import { type HeaderLine, decodedAs, decodedWords, fileNameOf, isText } from '../headers.ts';
import type { Value } from './wire.ts';

// What a mail is made of, as the server tells it (BODYSTRUCTURE), and how its parts are written.

export interface Part {
  /** Its number in the mail, by which it is asked for: `2.1`. */
  section: string;
  type: string;
  name: string;
  charset: string | undefined;
  /** `base64`, `quoted-printable`, or any other word for bytes as they are. */
  encoding: string;
  /** As it is sent. */
  octets: number;
  isAttached: boolean;
  /** `attachment`, `inline` or nothing. */
  disposition: string;
  contentId: string;
}
const MOST_PARTS = 500;

const wordIn = (v: Value | undefined): string =>
  typeof v === 'string' ? v : Buffer.isBuffer(v) ? decodedAs(v, undefined) : '';
/** `("charset" "utf-8" "name" "a.pdf")`. */
function paramsIn(v: Value | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(v)) return out;
  for (let i = 0; i + 1 < v.length; i += 2) out.set(wordIn(v[i]).toLowerCase(), wordIn(v[i + 1]));
  return out;
}
/**
 * A value as it was meant. When a mail has it in two forms, the plain one is for programs that know no other, with a sign in
 * place of each letter that it cannot hold: `caf_.pdf`.
 */
export function paramOf(all: ReadonlyMap<string, string>, name: string): string {
  const { text, isWhole } = codedOf(all, name);
  // What cannot be read in its own letters says less than the plain one.
  return isWhole ? text : decodedWords(all.get(name) ?? text);
}
/**
 * One that may be cut into pieces, `name*0*`, or name its encoding, `name*=utf-8''a%20b` (RFC 2231). `isWhole`: it is there,
 * and each of its bytes says something. The sign for a letter that nobody could read can stand in a name by itself.
 */
function codedOf(all: ReadonlyMap<string, string>, name: string): { text: string; isWhole: boolean } {
  const pieces: { text: string; isCoded: boolean }[] = [];
  const whole = all.get(`${name}*`);
  if (whole !== undefined) pieces.push({ text: whole, isCoded: true });
  for (let n = 0; pieces.length === n && n < 100; n += 1) {
    const [text, coded] = [all.get(`${name}*${n}`), all.get(`${name}*${n}*`)];
    if (coded !== undefined) pieces.push({ text: coded, isCoded: true });
    else if (text !== undefined) pieces.push({ text, isCoded: false });
  }
  const [first] = pieces;
  if (first === undefined) return { text: '', isWhole: false };
  const said = first.isCoded ? /^([^']*)'[^']*'/.exec(first.text) : null;
  if (said !== null) first.text = first.text.slice(said[0].length);
  const bytes = pieces.map(({ text, isCoded }) =>
    isCoded
      ? Buffer.from(
          text.replaceAll(/%([0-9a-f]{2})/gi, (_, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          ),
          'latin1',
        )
      : Buffer.from(text),
  );
  const [joined, charset] = [Buffer.concat(bytes), said?.[1] === '' ? undefined : said?.[1]];
  const text = decodedAs(joined, charset);
  return { text, isWhole: text !== '' && (!text.includes('\ufffd') || isText(joined, charset)) };
}

/** All parts that hold something, from the first to the last. A mail that is attached is one file here. */
export function partsOf(structure: Value | undefined): Part[] {
  const out: Part[] = [];
  const walk = (v: Value | undefined, section: string): void => {
    if (!Array.isArray(v) || out.length >= MOST_PARTS) return;
    if (Array.isArray(v[0])) {
      const inner = v.findIndex((x) => !Array.isArray(x));
      for (const [i, x] of v.slice(0, inner < 0 ? undefined : inner).entries())
        walk(x, section === '' ? String(i + 1) : `${section}.${i + 1}`);
      return;
    }
    const type = `${wordIn(v[0])}/${wordIn(v[1])}`.toLowerCase();
    const params = paramsIn(v[2]);
    // The number of lines of a text, and all that is told of an attached mail, stand before the further fields.
    const more = type.startsWith('text/') ? 8 : type === 'message/rfc822' ? 10 : 7;
    const said = v[more + 1];
    const how = Array.isArray(said) ? wordIn(said[0]).toLowerCase() : '';
    const given = Array.isArray(said) ? paramOf(paramsIn(said[1]), 'filename') : '';
    out.push({
      ...{ section: section === '' ? '1' : section, type },
      name: fileNameOf(given === '' ? paramOf(params, 'name') : given),
      charset: params.get('charset'),
      ...{ encoding: wordIn(v[5]).toLowerCase(), octets: Number(v[6] ?? 0) || 0 },
      ...{ isAttached: how === 'attachment', disposition: how, contentId: wordIn(v[3]) },
    });
  };
  walk(structure, '');
  return out;
}

/** How large the part is once it is unpacked: of 78 signs in a line of Base64 there are 57 bytes. */
export const sizeOf = (p: Part): number =>
  p.encoding === 'base64' ? Math.floor((p.octets * 57) / 78) : p.octets;
export function unpacked(bytes: Buffer, encoding: string): Buffer {
  if (encoding === 'base64')
    return Buffer.from(bytes.toString('latin1').replaceAll(/[^\w+/=-]/g, ''), 'base64');
  if (encoding !== 'quoted-printable') return bytes;
  const text = bytes
    .toString('latin1')
    .replaceAll(/[ \t]+(?=\r?\n|$)/g, '')
    .replaceAll(/=\r?\n/g, '')
    .replaceAll(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  return Buffer.from(text, 'latin1');
}

/** The lines above a mail. One that goes on in the next line is one. */
export function linesOf(bytes: Buffer): HeaderLine[] {
  return decodedAs(bytes, undefined)
    .replaceAll(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .flatMap((line) => {
      const at = line.indexOf(':');
      return at < 1 ? [] : [{ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() }];
    });
}
