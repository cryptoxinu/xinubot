import type { TokenUsage } from '../types.ts';
import type { WireCall } from '../wire.ts';
import { readText } from '../transport.ts';
import { type Obj, objOf } from './usage.ts';

// What the ways of asking for a picture have in common: one request, and one answer that is read whole.

/** A picture of the sizes that are asked for has a tenth of that, written in base64. */
const MOST_BYTES = 64 * 1024 * 1024;

export interface Asked {
  prompt: string;
  /** The one to change. */
  source: { mediaType: string; base64: string } | null;
}
export function askedIn(c: WireCall): Asked {
  const blocks = c.messages.flatMap((m) => m.content);
  const [source] = blocks.flatMap((b) => (b.type === 'image' ? [b] : []));
  return {
    prompt: blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
    source:
      source === undefined
        ? null
        : { mediaType: source.mediaType, base64: Buffer.from(source.bytes).toString('base64') },
  };
}

export async function askFor(
  c: WireCall,
  path: string,
  headers: Record<string, string>,
  body: Obj,
): Promise<{ ok: boolean; answer: Obj }> {
  const res = await c.transport.fetch(`${c.baseUrl}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await readText(res, MOST_BYTES);
  try {
    return { ok: res.ok, answer: objOf(JSON.parse(text)) };
  } catch (e) {
    // What an answer without a picture says for itself is sorted by its status.
    if (!res.ok) return { ok: false, answer: {} };
    throw e;
  }
}

export const count = (v: unknown): number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0;
export const usageOf = (
  input: { all: number; words: number },
  output: { all: number; words: number },
): TokenUsage | null =>
  input.all + output.all === 0
    ? null
    : {
        ...{ input: input.all, cachedRead: 0, cacheWrite: 0, output: output.all, units: {} },
        words: { input: input.words, output: output.words },
      };
export const bytesOf = (v: unknown): Uint8Array | null =>
  typeof v === 'string' && v !== '' ? Buffer.from(v, 'base64') : null;
/** The words of a list that the vendor has published. Anything else could be a piece of the request. */
export const listedIn = (known: ReadonlySet<string>, v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && known.has(x)) as string[];
