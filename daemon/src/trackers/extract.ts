import type { Json, JsonObject } from '@xinu/proto';
import { type OneCall, askOnce } from '../tasks/teach/one-call.ts';
import type { WriterParts } from '../tasks/teach/writer.ts';
import type { SourceItem } from './items.ts';
import { folded } from './values.ts';

// A mail or a meeting becomes values of a tracker (L93, rules 13 to 15): one question to a model that has no tool, no memory
// and no word of the conversation, and code that believes nothing of its answer that does not stand in the text.

const MOST_TOKENS = 1200;
const MOST_MS = 60_000;
/** The first answer and one more. */
const TRIES = 2;

/** Reads one kind of thing out of an item. */
export interface Extractor<T, With = undefined> {
  name: string;
  /** What the model is told. It is the same for every item. */
  system: string;
  /** The closed form of its answer. */
  output: JsonObject;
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

/** Null: no answer could be used, twice. A limit of the run that is reached is thrown. */
export async function extracted<T, With>(
  p: WriterParts,
  x: Extractor<T, With>,
  o: { of: OneCall; stepId: string; item: SourceItem; more: With },
  signal: AbortSignal,
): Promise<T | null> {
  for (let n = 0; n < TRIES; n += 1) {
    const said = await askOnce(
      p,
      o.of,
      {
        ...{ system: x.system, body: x.requestOf(o.item, o.more), output: x.output, labels: o.item.labels },
        // The second one is a request of its own in what the run cost.
        ...{ maxOutputTokens: MOST_TOKENS, ms: MOST_MS, stepId: n === 0 ? o.stepId : `${o.stepId}:again` },
      },
      signal,
    );
    signal.throwIfAborted();
    const raw = said === null ? null : objectIn(said);
    const got = raw === null ? null : x.validate(raw, o.item, o.more);
    if (got !== null) return got;
  }
  return null;
}

/** The text between two lines that nothing in it can end. */
export function quoted(item: SourceItem): string {
  const text = item.text.replaceAll('<<<', '< < <').replaceAll('>>>', '> > >');
  return `<<<TEXT\n${text}\nTEXT>>>`;
}
/** Words that stand in the text just so, on one line. Null: they do not, or they are too long to be a quotation. */
export function literal(text: string, v: Json | undefined, most: number): string | null {
  if (typeof v !== 'string') return null;
  const line = v.replaceAll(/\s+/g, ' ').trim();
  return line === '' || line.length > most || !folded(text).includes(folded(line)) ? null : line;
}
