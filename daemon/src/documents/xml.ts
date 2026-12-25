import { DocFault, LIMITS, broken, tooLarge } from './limits.ts';
import { sax } from './sax.ts';

/** Names without their prefix: programs choose their own (`x:row`, `row`). */
export type Attributes = Record<string, string | undefined>;
export interface XmlReader {
  open?: (name: string, attributes: Attributes) => void;
  /** A long text comes in several parts. */
  text?: (text: string) => void;
  close?: (name: string) => void;
  whole?: Whole;
}

/**
 * Small elements that come a million times, taken in one step. The parser looks at every sign, and a sheet of 100,000
 * rows kept it busy for longer than all the rest. It still judges the part: only an element that is whole, balanced and
 * free of `&` is taken out of what it reads, and only where it says that it stands directly inside `path`.
 */
export interface Whole {
  path: readonly string[];
  /** How each of them begins. */
  start: string;
  /** Sticky, and matches one whole element or nothing. */
  pattern: RegExp;
  take: (found: RegExpExecArray) => void;
  /**
   * Sticky, for the step from the last element of `path` into the next one of the same name, as `</row><row r="5">`. The
   * parser stays where it is, as it is inside such an element before the step and after it.
   */
  step: RegExp;
  stepped: (found: RegExpExecArray) => void;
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

/** Gives a piece to the parser, but for the elements that `whole` takes. What is not of its form goes the slow way. */
function feed(parser: ReturnType<typeof sax.parser>, piece: string, whole: Whole): void {
  const { path, start, pattern, step } = whole;
  const isInside = (): boolean =>
    parser.state === sax.STATE.TEXT &&
    parser.tags.length === path.length &&
    path.every((name, i) => parser.tags[i]?.name === name);
  let from = 0;
  for (let at = piece.indexOf(start); at !== -1; at = piece.indexOf(start, Math.max(at + 1, from))) {
    parser.write(piece.slice(from, at));
    from = at;
    if (!isInside()) continue;
    pattern.lastIndex = at;
    for (;;) {
      for (let found = pattern.exec(piece); found !== null; found = pattern.exec(piece)) {
        whole.take(found);
        from = pattern.lastIndex;
      }
      step.lastIndex = from;
      const next = step.exec(piece);
      if (next === null) break;
      whole.stepped(next);
      pattern.lastIndex = from = step.lastIndex;
    }
  }
  parser.write(piece.slice(from));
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
      const piece = decoder.decode(chunk, { stream: true });
      if (r.whole === undefined) parser.write(piece);
      else feed(parser, piece, r.whole);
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
