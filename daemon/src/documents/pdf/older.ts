import type { PDFDocument } from '@cantoo/pdf-lib';
import { readXml } from '../xml.ts';
import { type Library, library, loaded } from './library.ts';

/** An element of the data of the older description (XFA). */
interface Part {
  name: string;
  text: string;
  parts: Part[];
}
/** Elements that belong to one value: the lines of a text with formats, and the choices of a list. */
const OF_VALUE = /^(?:body|value)$/;

/**
 * What the older description of a form (XFA) holds for its text fields without a value of their own. The library for
 * reading looks a field up by its name, and where a group of fields has the same name it gives the texts of the whole
 * group, as `000` for three boxes that are off. Fields that are not found by their exact path are left out, and so are
 * all of them where nobody can take the file apart: then what the library says stands.
 */
export async function textsInOlder(bytes: Buffer): Promise<ReadonlyMap<string, string>> {
  const texts = new Map<string, string>();
  try {
    const l = await library();
    const pdf = await loaded(l, bytes, false);
    const data = await dataIn(l, pdf);
    if (data === undefined) return texts;
    for (const [f] of pdf.catalog.getAcroForm()?.getAllFields() ?? []) {
      if (!(f instanceof l.PDFAcroText) || f.getInheritableAttribute(l.PDFName.of('V')) !== undefined)
        continue;
      const name = f.getFullyQualifiedName() ?? '';
      const text = textAt(data, name);
      if (text !== undefined) texts.set(name, text);
    }
    return texts;
  } catch {
    // A file that is locked or not sound is read all the same, as far as the library for reading gets.
    return new Map();
  }
}

function textAt(data: Part, path: string): string | undefined {
  let at: Part | undefined = data;
  for (const step of path.split('.')) {
    const [, name = '', place = '0'] = /^(.+?)(?:\[(\d+)\])?$/.exec(step) ?? [];
    at = at?.parts.filter((p) => p.name === name)[Number(place)];
  }
  if (at?.parts.some((p) => OF_VALUE.test(p.name)) === true) return undefined;
  // A group holds other fields, and nothing of its own.
  return at === undefined || at.parts.length === 0 ? at?.text : '';
}

async function dataIn(l: Library, pdf: PDFDocument): Promise<Part | undefined> {
  const xfa = pdf.catalog.getAcroForm()?.dict.lookup(l.PDFName.of('XFA'));
  const all = xfa instanceof l.PDFArray ? xfa.asArray().map((_, i) => xfa.lookup(i)) : [xfa];
  const named = all.findIndex(
    (o) => (o instanceof l.PDFString || o instanceof l.PDFHexString) && o.decodeText() === 'datasets',
  );
  // The parts stand one behind the other, each after its name. Else all of it is one text.
  const stream = all[named + 1];
  if (!(stream instanceof l.PDFRawStream) || (named < 0 && all.length > 1)) return undefined;
  const top: Part = { name: '', text: '', parts: [] };
  const open = [top];
  await readXml('XFA', bytesOf(l.decodePDFRawStream(stream).decode()), {
    open: (name) => {
      const part: Part = { name, text: '', parts: [] };
      open.at(-1)?.parts.push(part);
      open.push(part);
    },
    text: (text) => {
      const part = open.at(-1);
      if (part !== undefined) part.text += text;
    },
    close: () => {
      open.pop();
    },
  });
  return [top, ...top.parts]
    .flatMap((p) => p.parts)
    .find((p) => p.name === 'datasets')
    ?.parts.find((p) => p.name === 'data');
}
// eslint-disable-next-line @typescript-eslint/require-await
async function* bytesOf(all: Uint8Array): AsyncGenerator<Buffer> {
  yield Buffer.from(all);
}
