import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { shownKey } from '../predicates.ts';
import {
  type AskParts,
  type Asked,
  asSent,
  includingRows,
  isRecord,
  marked,
  parsed,
  request,
} from './ask.ts';
import { CARE, CARE_WORDS, type Care, careIn } from './care.ts';

const OUTPUT: JsonObject = {
  type: 'object',
  properties: { statements: { type: 'array', items: CARE } },
  required: ['statements'],
  additionalProperties: false,
};
const SYSTEM = `${readFileSync(join(import.meta.dirname, 'care.md'), 'utf8').trim()}\n\n${CARE_WORDS}`;

/** The second reading of one message. It is told nothing of the first. Null when no model answered as it should. */
export async function readAgain(
  p: AskParts,
  q: Omit<Asked, 'today' | 'isEnd'>,
  signal: AbortSignal,
): Promise<Care[] | null> {
  const rows = q.shown.map((f) => `${f.subject} | ${shownKey(f.predicate)} | ${f.value}`);
  const body = [
    ...(q.previous.trim() === '' ? [] : [marked('assistant_said', q.previous)]),
    ...(rows.length === 0 ? [] : [marked('stored_rows', rows.join('\n'))]),
    marked('owner_said', asSent(q.words)),
  ].join('\n\n');
  const read = await request(
    p,
    { ...q, labels: includingRows(q.labels, q.shown) },
    { system: [{ text: SYSTEM, cacheMark: true }], body, output: OUTPUT },
    signal,
  );
  if ('why' in read) return null;
  const whole = parsed(read.said.slice(read.said.indexOf('{'), read.said.lastIndexOf('}') + 1));
  if (!isRecord(whole) || !Array.isArray(whole['statements'])) return null;
  const all = whole['statements'].map(careIn);
  // Where one is out of shape, nobody knows what it would have said.
  return all.every((c) => c !== null) ? all : null;
}
