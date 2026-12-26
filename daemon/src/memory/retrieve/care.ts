import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { type Stems, isStop, wordsOf } from './stems.ts';

const { predicates, ...topics } = parse(
  readFileSync(join(import.meta.dirname, 'care.yaml'), 'utf8'),
) as Record<string, string> & { predicates: string[] };

let known: ReadonlySet<string> | null = null;
/** The predicates that matter for somebody's safety, and the stems of the words that make them matter. */
export function careWords(stems: Stems): { predicates: readonly string[]; stems: ReadonlySet<string> } {
  known ??= new Set(stems.of(Object.values(topics).flatMap(wordsOf)).flat());
  return { predicates, stems: known };
}
/** Whether a text names what a value is about: "cashews" of an allergy. */
export const caredFor = (stems: Stems, text: string, value: string): boolean =>
  stems.has(text, new Set(stems.of(wordsOf(value).filter((w) => w.length > 2 && !isStop(w))).flat()));
