import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../lib.ts';

/** The one list of the parts that are on trial (L95). It is read as text, since the act asks it of another commit. */
export const LIST = 'daemon/src/features/list.ts';
const MOST_DAYS = 180;
const DAY_MS = 24 * 60 * 60_000;

export interface OnTrial {
  id: string;
  since: string;
  until: string;
  moved?: string;
  why?: string;
}

export function featuresIn(root: string): OnTrial[] {
  const text = readFileSync(join(root, LIST), 'utf8');
  const list = /export const FEATURES = \{\n([\s\S]*?)^\} as const/m.exec(text)?.[1];
  // An empty one stands on one line.
  if (list === undefined) {
    if (/export const FEATURES = \{\} as const/.test(text)) return [];
    throw new Error(`${LIST} cannot be read`);
  }
  return [...list.matchAll(/^ {2}'?([\w-]+)'?: \{\n([\s\S]*?)^ {2}\},$/gm)].map(([, id = '', body = '']) => {
    const of = (field: string): string | undefined =>
      new RegExp(`^ {4}${field}:\\s*(['"])(.*)\\1,$`, 'm').exec(body)?.[2];
    const [moved, why] = [of('moved'), of('why')];
    return {
      ...{ id, since: of('since') ?? '', until: of('until') ?? '' },
      ...(moved === undefined ? {} : { moved }),
      ...(why === undefined ? {} : { why }),
    };
  });
}

/** What is wrong with a line whatever the day is. */
export function checkFeatures(root: string): Finding[] {
  return featuresIn(root).flatMap(({ id, since, until, moved, why }) => {
    const [from, end] = [Date.parse(moved ?? since), Date.parse(until)];
    const say = (rule: string, note: string): Finding[] => [{ rule, file: LIST, note: `${id}: ${note}` }];
    if (Number.isNaN(from) || Number.isNaN(end)) return say('feature-without-a-day', 'since, until or moved');
    if (moved !== undefined && (why ?? '').trim() === '') return say('feature-moved', 'it needs a reason');
    if (end - from > MOST_DAYS * DAY_MS)
      return say('feature-too-long', `its switch goes ${MOST_DAYS} days after it came, at the latest`);
    return [];
  });
}

/** The parts whose switch should be gone. A release is refused for them, and every other check only says so. */
export const overdue = (root: string, today: string): string[] =>
  featuresIn(root)
    .filter(({ until }) => until < today)
    .map(
      ({ id, until }) =>
        `The switch "${id}" was to go by ${until}. Take it out, or move the day and say why.`,
    );
export const dayOf = (at: Date): string => at.toISOString().slice(0, 10);
