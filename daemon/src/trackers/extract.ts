import type { Json, JsonObject } from '@xinu/proto';
import { type OneCall, askOnce } from '../tasks/teach/one-call.ts';
import type { WriterParts } from '../tasks/teach/writer.ts';
import type { SourceItem } from './items.ts';
import { folded } from './values.ts';

// A mail or a meeting becomes values of a tracker (L93, rules 13 to 15): one question to a model that has no tool, no memory
// and no word of the conversation, and code that believes nothing of its answer that does not stand in the text.

const MOST_MS = 60_000;

/** Reads one kind of thing out of an item. */
export interface Extractor<T, With = undefined> {
  name: string;
  /** What the model is told. It is the same for every item. */
  system: string;
  /** The closed form of its answer. */
  output: JsonObject;
  /** So long an answer can be. */
  mostTokens: number;
  /** The item as it is asked about, with what code knows beside it. */
  requestOf(item: SourceItem, more: With): string;
  /** What holds of an answer in that form. Null: it has not the form. */
  validate(raw: JsonObject, item: SourceItem, more: With): T | null;
}

const objectIn = (said: string): JsonObject | null => {
  try {
    const v = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)) as Json;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * Null: no answer could be used. The client asks a model once more by itself when its answer has not the form, so nobody
 * does so here. A limit of the run that is reached is thrown.
 */
export async function extracted<T, With>(
  p: WriterParts,
  x: Extractor<T, With>,
  o: { of: OneCall; stepId: string; item: SourceItem; more: With },
  signal: AbortSignal,
): Promise<T | null> {
  const said = await askOnce(
    p,
    o.of,
    {
      ...{ system: x.system, body: x.requestOf(o.item, o.more), output: x.output, labels: o.item.labels },
      ...{ maxOutputTokens: x.mostTokens, ms: MOST_MS, stepId: o.stepId },
    },
    signal,
  );
  signal.throwIfAborted();
  const raw = said === null ? null : objectIn(said);
  return raw === null ? null : x.validate(raw, o.item, o.more);
}

/** The text between two lines that nothing in it can end. */
export function quoted(item: SourceItem): string {
  const text = item.text.replaceAll('<<<', '< < <').replaceAll('>>>', '> > >');
  return `<<<TEXT\n${text}\nTEXT>>>`;
}
const BREAK = /[\r\n\u2028\u2029]/u;
export const linesOf = (text: string): string[] => text.split(BREAK);

/** Words that stand in the text just so, on one line. Null: they do not, or they are too long to be a quotation. */
export function literal(text: string, v: Json | undefined, most: number): string | null {
  if (typeof v !== 'string' || BREAK.test(v)) return null;
  const line = v.replaceAll(/\s+/g, ' ').trim();
  if (line === '' || line.length > most) return null;
  const words = folded(line);
  return linesOf(text).some((source) => folded(source).includes(words)) ? line : null;
}
