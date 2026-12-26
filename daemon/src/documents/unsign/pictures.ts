import { isPlaceToSign } from '../pdf/owners-fields.ts';
import { attribute, plain, utf8 } from '../patch/zip.ts';

/** A picture, or a drawing by hand, that stands in the text of a file or over its cells. */
export interface Drawing {
  from: number;
  to: number;
  /** Drawn with a pen, and not put there from a file. */
  isInk: boolean;
  /** Its own name says that it is a signature, or that it is something else, as `logo` does. */
  isNamed: boolean;
  isOther: boolean;
}
/** The elements of this kind that lie in no other one of them. */
export function outermost(xml: string, names: string): { from: number; to: number; text: string }[] {
  const tag = new RegExp(`<(/?)((?:[\\w.-]+:)?(?:${names}))(?=[\\s/>])[^>]*?(/?)>`, 'g');
  const out: { from: number; to: number; text: string }[] = [];
  let [depth, from] = [0, 0];
  for (const m of xml.matchAll(tag)) {
    const isClose = m[1] === '/';
    if (!isClose && depth === 0) from = m.index;
    if (m[3] !== '/') depth += isClose ? -1 : 1;
    if (depth < 0) return [];
    const to = m.index + m[0].length;
    if (depth === 0) out.push({ from, to, text: xml.slice(from, to) });
  }
  return out;
}

const PICTURE = /<(?:[\w.-]+:)?(?:blip|imagedata|contentPart)[\s/>]/;
/** The line for a digital signature shows an empty picture, and a box with text is judged by its text. */
const NO_SIGNATURE = /<(?:[\w.-]+:)?(?:signatureline|txbxContent|chart|relIds|OLEObject)[\s/>]/;
/** What Word and Excel call a drawing by hand, in the languages of its editions. */
const INK = /^\s*(?:ink|freihand|entrada de l[a\u00e1]piz|encre|input penna|inkt)(?:\s+\d+)?\s*$/iu;

const OTHER =
  /(?<!\p{L})(logo\p{L}*|qr|barcode|icon|banner|flag|map|chart|photo|portrait|siegel|wappen|briefkopf|letterhead|foto|karte)(?!\p{L})/iu;

/** The pictures of a text, or those over the cells of a sheet, where `names` are the elements that hold them. */
export const drawingsIn = (xml: string, names: string): Drawing[] =>
  outermost(xml, names).flatMap(({ from, to, text }) => {
    if (!PICTURE.test(text) || NO_SIGNATURE.test(text)) return [];
    const said = [...text.matchAll(/<(?:[\w.-]+:)?(?:docPr|cNvPr|shape|imagedata)\s([^>]*)>/g)].flatMap(
      ([, a = '']) =>
        ['name', 'descr', 'title', 'alt', '(?:\\w+:)?title'].flatMap((k) => {
          const [first = ''] = plain(utf8(attribute(a, k) ?? '')).split(/[\r\n]/);
          const words = first.replaceAll(/[_-]+|\.\w{3,4}$/g, ' ');
          return words.trim() === '' ? [] : [words.trim()];
        }),
    );
    const isInk = /<(?:[\w.-]+:)?contentPart[\s/>]/.test(text) || said.some((w) => INK.test(w));
    const isNamed = said.some((w) => isPlaceToSign(w));
    return [{ from, to, isInk, isNamed, isOther: !isInk && !isNamed && said.some((w) => OTHER.test(w)) }];
  });
