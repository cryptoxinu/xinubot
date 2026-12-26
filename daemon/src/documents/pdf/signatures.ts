import { X509Certificate, createHash, verify } from 'node:crypto';
import type { PDFArray, PDFDict, PDFDocument, PDFObject } from '@cantoo/pdf-lib';
import type { Library } from './library.ts';

/**
 * Who has signed. A publisher signs the blank form, to open it for Adobe's Reader (usage rights) or to state who it is
 * from and what may be done with it (a certification). A person signs in a field, for what stands above it.
 */
export interface Signatures {
  /** Usage rights, `UR` and `UR3`. Adobe's Reader alone judges them, so nobody else can tell whether they still hold. */
  isOpened: boolean;
  certified: Certified | null;
  /** How many others there are: of persons, of witnesses of the time, and any whose sense is not clear. */
  others: number;
  /** The fields, or the places of a field, that hold one of those. */
  persons: { field: PDFDict; signature?: PDFDict }[];
}
export interface Certified {
  signature: PDFDict;
  /** The field that it stands in, and whether a page shows it. */
  field: PDFDict | null;
  isSeen: boolean;
  /** 1 allows no change, 2 the filling of fields, 3 remarks as well. */
  allows: number;
  /** Fields that it closes. */
  locks: boolean;
}

const dictOf = (l: Library, pdf: PDFDocument, o: PDFObject | undefined): PDFDict | undefined => {
  const found = pdf.context.lookup(o);
  return found instanceof l.PDFDict ? found : undefined;
};
const at = (l: Library, d: PDFDict | undefined, key: string): PDFObject | undefined =>
  d?.lookup(l.PDFName.of(key));
/** The transforms that a signature names, such as `DocMDP`, with their parameters. */
function transforms(l: Library, pdf: PDFDocument, signature: PDFDict): Map<string, PDFDict | undefined> {
  const all = at(l, signature, 'Reference');
  if (!(all instanceof l.PDFArray)) return new Map();
  return new Map(
    all.asArray().map((o) => {
      const d = dictOf(l, pdf, o);
      const params = at(l, d, 'TransformParams');
      return [
        String(at(l, d, 'TransformMethod')).slice(1),
        params instanceof l.PDFDict ? params : undefined,
      ] as const;
    }),
  );
}

export const isSigned = (s: Signatures): boolean => s.isOpened || s.certified !== null || s.others > 0;

export function signaturesIn(l: Library, pdf: PDFDocument, bytes: Buffer): Signatures {
  const perms = at(l, pdf.catalog, 'Perms');
  const byPerms = (key: string): PDFDict | undefined => {
    const d = perms instanceof l.PDFDict ? at(l, perms, key) : undefined;
    return d instanceof l.PDFDict ? d : undefined;
  };
  const usage = new Set([byPerms('UR'), byPerms('UR3')].filter((d) => d !== undefined));
  const certification = byPerms('DocMDP');
  const others = new Set<PDFDict>();
  const persons: Signatures['persons'] = [];
  let field: PDFDict | null = null;
  const objects: PDFDict[] = [];
  const open = pdf.context.enumerateIndirectObjects().map(([, o]) => o);
  // A signature may lie within its field, and that one within the page. References lead to what is in the list itself.
  for (let o = open.pop(); o !== undefined; o = open.pop()) {
    if (o instanceof l.PDFArray) open.push(...o.asArray());
    if (!(o instanceof l.PDFDict)) continue;
    objects.push(o);
    for (const [, x] of o.entries()) open.push(x);
  }
  for (const d of objects) {
    const held = at(l, d, 'V');
    const isHeld =
      held instanceof l.PDFDict && (held === certification || held.has(l.PDFName.of('ByteRange')));
    if (isHeld && held === certification) field = d;
    else if (isHeld || (held !== undefined && String(at(l, d, 'FT')) === '/Sig'))
      persons.push({ field: d, ...(held instanceof l.PDFDict ? { signature: held } : {}) });
    if (String(at(l, d, 'FT')) === '/Sig' || d.has(l.PDFName.of('ByteRange'))) {
      const isField = !d.has(l.PDFName.of('ByteRange'));
      const signature = isField ? at(l, d, 'V') : d;
      if (!(signature instanceof l.PDFDict)) {
        // A value that is no signature in a field for one says nothing good.
        if (signature !== undefined) others.add(d);
      } else if (signature !== certification) {
        const by = transforms(l, pdf, signature);
        if (!isField && (by.has('UR') || by.has('UR3'))) usage.add(signature);
        else if (!usage.has(signature)) others.add(signature);
      }
    }
  }
  const by = certification === undefined ? new Map<string, undefined>() : transforms(l, pdf, certification);
  const allows = at(l, by.get('DocMDP'), 'P');
  // A signature names the bytes that it covers, also one that stands where none is looked for.
  const ranges = bytes.toString('latin1').match(/\/ByteRange\s*\[/g)?.length ?? 0;
  const isMissed = ranges > usage.size + others.size + (certification === undefined ? 0 : 1);
  return {
    isOpened: usage.size > 0,
    certified:
      certification === undefined
        ? null
        : {
            ...{ signature: certification, field, isSeen: field !== null && isSeen(l, field) },
            ...{ allows: allows instanceof l.PDFNumber ? allows.asNumber() : 2, locks: by.has('FieldMDP') },
          },
    others: isMissed ? Math.max(1, others.size) : others.size,
    persons,
  };
}
/** Whether a field shows something on a page: it has a size and is not hidden. */
function isSeen(l: Library, field: PDFDict): boolean {
  const kids = at(l, field, 'Kids');
  const widgets =
    kids instanceof l.PDFArray ? kids.asArray().map((_, i) => kids.lookup(i)) : [field as PDFObject];
  return widgets.some((w) => {
    const rect = w instanceof l.PDFDict ? at(l, w, 'Rect') : undefined;
    if (!(w instanceof l.PDFDict) || !(rect instanceof l.PDFArray)) return false;
    const [left = 0, bottom = 0, right = 0, top = 0] = numbersOf(l, rect);
    const flags = at(l, w, 'F');
    const isHidden = flags instanceof l.PDFNumber && (flags.asNumber() & 0b100010) !== 0;
    return !isHidden && Math.abs(right - left) * Math.abs(top - bottom) > 0;
  });
}
const numbersOf = (l: Library, a: PDFArray): number[] =>
  a.asArray().map((_, i) => {
    const n = a.lookup(i);
    return n instanceof l.PDFNumber ? n.asNumber() : NaN;
  });

/**
 * Whether the signature is whole: it covers all of the first `length` bytes but itself, they are what was signed, and
 * the key of its certificate signed it. Whether anybody trusts that certificate is the same before and after a change.
 * What cannot be told for sure is no.
 */
export function holds(l: Library, bytes: Buffer, length: number, signature?: PDFDict): boolean {
  const range = at(l, signature, 'ByteRange');
  const contents = at(l, signature, 'Contents');
  if (!(range instanceof l.PDFArray) || !(contents instanceof l.PDFHexString)) return false;
  if (!/^\/(adbe\.pkcs7\.detached|ETSI\.CAdES\.detached)$/.test(String(at(l, signature, 'SubFilter'))))
    return false;
  const [from, first, second, rest, ...more] = numbersOf(l, range);
  if (from !== 0 || first === undefined || second === undefined || rest === undefined || more.length > 0)
    return false;
  if (!(first > 0 && second > first && second + rest === length)) return false;
  // Nothing but the signature itself stands in the gap.
  const gap = bytes.subarray(first, second).toString('latin1');
  if (!/^<[0-9a-f\s]*>$/i.test(gap) || gap.slice(1, -1).toLowerCase() !== contents.asString().toLowerCase())
    return false;
  try {
    const signed = [bytes.subarray(0, first), bytes.subarray(second, length)];
    return isSignedBy(Buffer.from(contents.asBytes()), signed);
  } catch {
    // Not written as this reads it, so nothing is proven.
    return false;
  }
}

/** The day that the signature names, as `2026-03-04`. */
export function signedOn(l: Library, signature: PDFDict): string | null {
  const said = at(l, signature, 'M');
  const text = said instanceof l.PDFString || said instanceof l.PDFHexString ? said.decodeText() : '';
  const [, year, month, day] = /^(?:D:)?(\d{4})(\d\d)(\d\d)/.exec(text) ?? [];
  return day === undefined ? null : `${year ?? ''}-${month ?? ''}-${day}`;
}
/** Who has signed, in the words of the signature or of its certificate. They are the signer's own and prove nothing. */
export function signerOf(l: Library, signature: PDFDict): string | null {
  const name = at(l, signature, 'Name');
  const said = name instanceof l.PDFString || name instanceof l.PDFHexString ? name.decodeText().trim() : '';
  if (said !== '') return said;
  const contents = at(l, signature, 'Contents');
  if (!(contents instanceof l.PDFHexString || contents instanceof l.PDFString)) return null;
  try {
    const [, content] = inside(next(Buffer.from(contents.asBytes())), SEQUENCE);
    const parts = inside(inside(content, FIRST)[0], SEQUENCE);
    const certificates = parts.find((p, i) => i > 2 && p.tag === FIRST);
    const all = inside(certificates, FIRST).map((c) => new X509Certificate(c.all));
    return ownerOf(all);
  } catch {
    // Written in another way than is read here, so nobody is named.
    return null;
  }
}

/** Whom the certificate of a signature names, among those that came with it. */
export function ownerOf(all: readonly X509Certificate[]): string | null {
  const own = all.find((c) => !c.ca) ?? all[0];
  return /^CN=(.+)$/m.exec(own?.subject ?? '')?.[1]?.trim() ?? null;
}

/** Bends that a hand draws. A frame with round corners has fewer. */
const LEAST_CURVES = 6;
/** Whether the picture of a field draws something else than letters and a frame, as a program for signing puts it there. */
export function drawsByHand(l: Library, widget: PDFDict): boolean {
  const all = at(l, widget, 'AP');
  const picture = all instanceof l.PDFDict ? at(l, all, 'N') : undefined;
  if (!(picture instanceof l.PDFStream)) return false;
  const text = (
    picture instanceof l.PDFRawStream
      ? Buffer.from(l.decodePDFRawStream(picture).decode())
      : Buffer.from(picture.getContents())
  ).toString('latin1');
  return /\sDo\b|\bBI\s/.test(text) || (text.match(/[\d.]\s+[cvy]\s/g)?.length ?? 0) >= LEAST_CURVES;
}

interface Der {
  tag: number;
  /** With its tag and length. */
  all: Buffer;
  body: Buffer;
}
/** The next value of DER. Other ways of writing, such as a length left open, are refused. */
function next(b: Buffer): Der {
  const [tag = 0, short = 0] = b;
  if (b.length < 2 || (tag & 0x1f) === 0x1f || short === 0x80) throw new RangeError('not DER');
  const size = short < 0x80 ? 0 : short & 0x7f;
  if (size > 4) throw new RangeError('too long');
  const length = size === 0 ? short : b.readUIntBE(2, size);
  const [from, to] = [2 + size, 2 + size + length];
  if (to > b.length) throw new RangeError('cut off');
  return { tag, all: b.subarray(0, to), body: b.subarray(from, to) };
}
function inside(d: Der | undefined, tag: number): Der[] {
  if (d?.tag !== tag) throw new RangeError('another value');
  const out: Der[] = [];
  for (let rest = d.body; rest.length > 0;) {
    const one = next(rest);
    out.push(one);
    rest = rest.subarray(one.all.length);
  }
  return out;
}
const [SEQUENCE, SET, OCTETS, OID, FIRST, SECOND] = [0x30, 0x31, 0x04, 0x06, 0xa0, 0xa1];
/** SHA-2 alone: viewers no longer take an older one for whole. */
const DIGESTS: Record<string, string> = {
  '608648016503040201': 'sha256',
  '608648016503040202': 'sha384',
  '608648016503040203': 'sha512',
};
const MESSAGE_DIGEST = '2a864886f70d010904';

/** CMS (RFC 5652) with one signer: its digest is that of the bytes, and one of its certificates has signed it. */
function isSignedBy(cms: Buffer, signed: Buffer[]): boolean {
  const [, content] = inside(next(cms), SEQUENCE);
  const parts = inside(inside(content, FIRST)[0], SEQUENCE);
  const signers = inside(parts.at(-1), SET);
  if (signers.length !== 1) return false;
  const [, , algorithm, attributes, , signature] = inside(signers[0], SEQUENCE);
  const name = DIGESTS[inside(algorithm, SEQUENCE)[0]?.body.toString('hex') ?? ''];
  if (name === undefined || attributes?.tag !== FIRST || signature?.tag !== OCTETS) return false;
  const stated = inside(attributes, FIRST)
    .map((a) => inside(a, SEQUENCE))
    .find(([id]) => id?.tag === OID && id.body.toString('hex') === MESSAGE_DIGEST)?.[1];
  const hash = createHash(name);
  for (const piece of signed) hash.update(piece);
  if (!hash.digest().equals(inside(stated, SET)[0]?.body ?? Buffer.alloc(0))) return false;
  // What is signed are the attributes, written as the set that they are.
  const text = Buffer.concat([Buffer.from([SET]), attributes.all.subarray(1)]);
  const certificates = parts.find((p, i) => i > 2 && p.tag === FIRST);
  if (certificates === undefined || parts.some((p) => p.tag === SECOND && p.body.length === 0)) return false;
  return inside(certificates, FIRST).some((c) => {
    if (c.tag !== SEQUENCE) return false;
    const { publicKey } = new X509Certificate(c.all);
    return verify(name, text, publicKey, signature.body);
  });
}
