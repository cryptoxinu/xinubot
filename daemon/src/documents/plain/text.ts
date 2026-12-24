import type { PlainText } from '../csv/read.ts';
import type { Doc, Unit } from '../text.ts';

/** A letter, a list or data in a text file: its lines, with their numbers. */
export function openText(text: string, { doubts, notes }: Pick<PlainText, 'doubts' | 'notes'>): Doc {
  const units: Unit[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, i) => {
    if (line.trim() !== '') units.push({ at: `line ${i + 1}`, text: line.trimEnd() });
  });
  return {
    ...{ kind: 'text', count: units.length, numbered: null, comments: [] },
    unit: (i) => Promise.resolve(units[i] ?? { at: '', text: '' }),
    outline: () => Promise.resolve([]),
    ...{ doubts, notes },
  };
}
