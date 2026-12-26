import type { PDFDict, PDFDocument, PDFObject, PDFRef } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import type { Library } from './library.ts';

/** Under this name the settings of the layers travel with a page, as the layers themselves do. */
const LUGGAGE = 'XinuLayers';
const SETTINGS = 'OCProperties';

/** Every layer that a page can show, with its reference. */
function layersIn(l: Library, pdf: PDFDocument, start: PDFObject): Map<PDFRef, PDFDict> {
  const found = new Map<PDFRef, PDFDict>();
  const seen = new Set<PDFObject>();
  const open: PDFObject[] = [start];
  for (let o = open.pop(); o !== undefined; o = open.pop()) {
    if (seen.has(o)) continue;
    seen.add(o);
    const x = pdf.context.lookup(o);
    if (x instanceof l.PDFArray) open.push(...x.asArray());
    const d = x instanceof l.PDFStream ? x.dict : x;
    if (!(d instanceof l.PDFDict)) continue;
    if (o instanceof l.PDFRef && String(d.lookup(l.PDFName.of('Type'))) === '/OCG') found.set(o, d);
    for (const [key, value] of d.entries())
      if (!['/Parent', '/P', `/${LUGGAGE}`].includes(String(key))) open.push(value);
  }
  return found;
}
const listIn = (l: Library, d: PDFDict | undefined, key: string): PDFObject[] => {
  const all = d?.lookup(l.PDFName.of(key));
  return all instanceof l.PDFArray ? all.asArray() : [];
};
const dictIn = (l: Library, d: PDFDict | undefined, key: string): PDFDict | undefined => {
  const found = d?.lookup(l.PDFName.of(key));
  return found instanceof l.PDFDict ? found : undefined;
};

/** Before the copy: gives the settings to this page, so that they come along and still mean the same layers. */
export function pack(l: Library, pdf: PDFDocument, page: PDFDict): void {
  const settings = pdf.catalog.get(l.PDFName.of(SETTINGS));
  if (settings !== undefined) page.set(l.PDFName.of(LUGGAGE), settings);
}

/** Which layers of a new file are switched off, and when a program switches them by itself. */
export class Layers {
  readonly #l: Library;
  readonly #pdf: PDFDocument;
  readonly #used = new Map<PDFRef, PDFDict>();
  readonly #off = new Set<PDFRef>();
  readonly #events: PDFDict[] = [];
  constructor(l: Library, pdf: PDFDocument) {
    [this.#l, this.#pdf] = [l, pdf];
  }

  /** After the copy of the pages of one file. */
  unpack(pages: readonly PDFDict[]): void {
    const l = this.#l;
    const N = (name: string) => l.PDFName.of(name);
    const settings = pages.map((p) => dictIn(l, p, LUGGAGE)).find((d) => d !== undefined);
    for (const page of pages) page.delete(N(LUGGAGE));
    const used = new Map(pages.flatMap((p) => [...layersIn(l, this.#pdf, p)]));
    const start = dictIn(l, settings, 'D');
    const isOff = String(start?.lookup(N('BaseState'))) === '/OFF';
    const [on, off] = [new Set(listIn(l, start, 'ON')), new Set(listIn(l, start, 'OFF'))];
    for (const [ref, layer] of used) {
      this.#used.set(ref, layer);
      if (isOff ? !on.has(ref) : off.has(ref)) this.#off.add(ref);
    }
    for (const o of listIn(l, start, 'AS')) {
      const event = this.#pdf.context.lookup(o);
      if (!(event instanceof l.PDFDict)) continue;
      const of = listIn(l, event, 'OCGs').filter((ref) => ref instanceof l.PDFRef && used.has(ref));
      if (of.length === 0) continue;
      const own = event.clone(this.#pdf.context);
      own.set(N('OCGs'), this.#pdf.context.obj(of));
      this.#events.push(own);
    }
  }

  /** Writes the settings for the layers that are in the file. Gives what the owner should know of them. */
  settle(): string[] {
    const [l, { context, catalog }] = [this.#l, this.#pdf];
    if (this.#used.size === 0) return [];
    const all = [...this.#used.keys()];
    catalog.set(
      l.PDFName.of(SETTINGS),
      context.obj({
        OCGs: all,
        D: { OFF: [...this.#off], Order: all, ...(this.#events.length === 0 ? {} : { AS: this.#events }) },
      }),
    );
    if (this.#off.size === 0) return [];
    const names = [...this.#off].map((ref) => {
      const name = this.#used.get(ref)?.lookup(l.PDFName.of('Name'));
      const isText = name instanceof l.PDFString || name instanceof l.PDFHexString;
      return `"${short(isText ? name.decodeText() : '?', 60)}"`;
    });
    return [
      `Switched off in the old file and in the new one, but still in it for whoever switches them on: the layers ${names.slice(0, 10).join(', ')}${names.length > 10 ? ` and ${names.length - 10} more` : ''}.`,
    ];
  }
}

/** Whether a page uses a layer of which the file does not say whether it is on. */
export function hasLostLayer(l: Library, pdf: PDFDocument): boolean {
  const known = new Set(listIn(l, dictIn(l, pdf.catalog, SETTINGS), 'OCGs'));
  return pdf.getPages().some((p) => [...layersIn(l, pdf, p.node).keys()].some((ref) => !known.has(ref)));
}
