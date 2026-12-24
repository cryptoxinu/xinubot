import { DocFault, LIMITS, broken, tooLarge } from './limits.ts';
import { sax } from './sax.ts';

/** Names without their prefix: programs choose their own (`x:row`, `row`). */
export type Attributes = Record<string, string | undefined>;
export interface XmlReader {
  open?: (name: string, attributes: Attributes) => void;
  /** A long text comes in several parts. */
  text?: (text: string) => void;
  close?: (name: string) => void;
}

const locals = new Map<string, string>();
/** The names in these files are few and come a million times. */
function localOf(name: string): string {
  let local = locals.get(name);
  if (local === undefined) {
    local = name.slice(name.indexOf(':') + 1);
    if (locals.size < 10_000) locals.set(name, local);
  }
  return local;
}

const isPlain = (attributes: Record<string, string>): boolean => {
  for (const name in attributes) if (name.includes(':')) return false;
  return true;
};
/** Where both are there, `id` is the one without a prefix and `:id` the one with it. */
function plain(attributes: Record<string, string>): Attributes {
  if (isPlain(attributes)) return attributes;
  const out: Attributes = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('xmlns')) continue;
    const local = localOf(name);
    out[local !== name && local in attributes ? `:${local}` : local] = value;
  }
  return out;
}

/** The two encodings that XML programs must know, by the mark at the front. */
function decoderFor(first: Buffer): TextDecoder {
  const mark = first.subarray(0, 2).toString('hex');
  const name =
    mark === 'fffe' || mark === '3c00'
      ? 'utf-16le'
      : mark === 'feff' || mark === '003c'
        ? 'utf-16be'
        : 'utf-8';
  return new TextDecoder(name, { fatal: true });
}

/** Reads one part as it unpacks. No type definition, no entity but the five of XML, nothing followed. */
export async function readXml(part: string, chunks: AsyncIterable<Buffer>, r: XmlReader): Promise<void> {
  const parser = sax.parser(true, { position: false, strictEntities: true, maxTagDepth: LIMITS.xmlDepth });
  parser.ondoctype = () => {
    throw broken(`${part} has a document type definition`);
  };
  parser.onerror = (e) => {
    throw e;
  };
  parser.onopentag = (tag) => r.open?.(localOf(tag.name), plain(tag.attributes));
  parser.onclosetag = (name) => r.close?.(localOf(name));
  parser.ontext = parser.oncdata = (text) => r.text?.(text);
  let decoder: TextDecoder | null = null;
  try {
    for await (const chunk of chunks) {
      decoder ??= decoderFor(chunk);
      parser.write(decoder.decode(chunk, { stream: true }));
    }
    parser.write(decoder?.decode() ?? '').close();
  } catch (e) {
    if (e instanceof DocFault) throw e;
    if (e instanceof Error && /depth/i.test(e.message))
      throw tooLarge(`${part} is nested deeper than ${LIMITS.xmlDepth} levels`);
    throw broken(`${part} is no sound XML`);
  }
}

/** Gathers the parts of one text and stops at the limit of a string. */
export class Gathered {
  #parts = '';
  add(text: string): void {
    this.#parts += text;
    if (this.#parts.length > LIMITS.text) throw tooLarge('one text in the file is longer than 1 MB');
  }
  take(): string {
    const text = this.#parts;
    this.#parts = '';
    return text;
  }
}
