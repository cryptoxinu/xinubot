import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { atRest } from '../trackers/at-rest.ts';
import { collectionsIn, isFromOutside, maySee } from '../trackers/rows.ts';
import type { Collection } from '../trackers/types.ts';
import { isLog, nameOf } from './entry.ts';
import { MARK } from './mark.ts';
import { hasOtherHome } from './one-home.ts';
import { mayBeEntry } from './patterns.ts';
import { isPrivate } from './private.ts';
import { SMALL } from './tables.ts';
import { tokensOf } from './tokens.ts';

/** Whoever says more than this wants something else as well, and the model sees that by itself. */
const MOST_WORDS = 14;
const MOST_TRACKERS = 12;
/** What people say of a state, with no number beside it. */
const STATE =
  /(?<!\p{L})(?:felt|feel|feeling|took|had|slept|woke|did|went|finished|skipped|missed|ran|swam|walked|trained|geschlafen|genommen|gelaufen|trainiert|geschwommen|gemacht|gegessen|getrunken)(?!\p{L})/iu;

/** Whether a message seems to tell of something that happened: short, with a number, a state or a word of health. */
export function tellsOfSomething(words: string): boolean {
  if (!mayBeEntry(words) || hasOtherHome(words)) return false;
  const all = tokensOf(words);
  if (all.length === 0 || all.length > MOST_WORDS) return false;
  return (
    all.some((t) => t.kind === 'number' || SMALL.has(t.word)) || STATE.test(words) || isPrivate(words, [])
  );
}

const fieldsOf = ({ schema }: Collection): string =>
  schema.fields
    .filter((f) => f.name !== MARK)
    .map((f) => `${f.name} ${f.type}`)
    .join(', ');
/** What it shows is what code takes: `capture.hint` tries each pattern that stands in it. */
export const HOW = `If the owner tells here of something that happened (a number, an amount, a state), write it down now with one call and ask nothing that their words answer. A new log: tool_call {"op":"call","name":"tracker","operation":"define","args":{"collection":"runs","fields":[{"name":"distance","type":"number"}],"row":{"distance":5},"capture":[{"words":["ran|jogged"],"slots":[{"field":"distance","type":"number","unit":"km"}]}]}}. The words of capture are those the owner used, so that the next one needs no model. The date is added. One that is there: operation "upsert" with collection, values and capture. The owner then reads a line with Undo, so say nothing of it. If the message is something else, leave this out.`;

/** How to write down what the owner tells, beside a message that no pattern has read. Empty for every other one. */
export function captureHint(
  r: Reader,
  w: { words: string; bot: string; space: string },
): { capture: string; labels: Labels } {
  if (!tellsOfSomething(w.words)) return { capture: '', labels: NONE };
  const resting = atRest(r, w.space);
  const there = collectionsIn(r, w.space)
    .filter((c) => maySee(r, c, w.bot) && c.schema.writers.includes(w.bot))
    .slice(0, MOST_TRACKERS);
  const lines = there.map(
    (c) =>
      `- ${c.slug} (${nameOf(c.slug)}${resting.has(c.slug) ? ', put away' : ''}${isLog(c.schema) ? ', a log' : ''}): ${fieldsOf(c)}`,
  );
  const labels = there
    .map((c): Labels => ({ ...NONE, private: true, spaces: [c.space], untrusted: isFromOutside(r, c) }))
    .reduce(unionLabels, NONE);
  return {
    capture: [HOW, ...(lines.length === 0 ? [] : ['There already:', ...lines])].join('\n'),
    labels,
  };
}
