import type { Json, JsonObject } from '@xinu/proto';
import { type Link, type ReadStep, addressesIn } from '../web/address-record.ts';
import { CUT } from './answer.ts';

/** What of an answer stood in the file. The rest is of code or of the model, such as the name that it gave a sum. */
const FROM_FILE = ['sheets', 'rows', 'hits', 'outline'] as const;

function* textsIn(value: Json | undefined): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (typeof value === 'object' && value !== null)
    for (const inner of Object.values(value)) yield* textsIn(inner);
}

/** Where a text goes on in the next answer the model chose the cut by its `offset`, so the word at the cut is none. */
const withoutCut = (text: string): string => text.slice(0, text.search(/\s\S*$/) + 1);

/**
 * An address that the writer of a file has shortened, as `https://example.com/a…/b`, `https://example.com/a...` or
 * `https://example.com/a [...]`.
 */
const SHORTENED = /[…⋯]|\.{3}[)\],;:!?*_]*$/;
/** Without those: what is left of one is the address of another page, or of none. */
const withoutShortened = (text: string): string =>
  text.replace(/https?:\/\/[^\s<>"'`{}|\\^]+(?:\s{1,3}[[(](?:…|⋯|\.{3})[\])])?/gi, (url) =>
    SHORTENED.test(url) ? ' ' : url,
  );

/**
 * The addresses in the documents that `sheet` and `doc` have read. A file counts that the owner sent, or that lies
 * outside the workspace, here or online; in the workspace a bot writes what it likes.
 */
export function documentLinks({ result }: ReadStep): Link[] {
  const [first = '{}', text = ''] = result.content.map((b) => (b.type === 'text' ? b.text : ''));
  const said = JSON.parse(first) as JsonObject;
  const { path, fileId, nextOffset } = said;
  const isOutside = (typeof path === 'string' && path.startsWith('/')) || typeof fileId === 'string';
  if (result.origin !== 'owner' && !isOutside) return [];
  const texts = FROM_FILE.flatMap((name) => [...textsIn(said[name])]);
  // The word at a cut is half an address at most.
  return [...texts.map((t) => t.replace(CUT, '')), nextOffset === undefined ? text : withoutCut(text)]
    .map(withoutShortened)
    .flatMap(addressesIn)
    .map((url) => ({ url, from: 'file' }));
}
