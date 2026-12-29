import { AREAS, KEYS } from './types.ts';

/** The names of the keys of an area. A risk that they know holds whatever is switched off (R-699, point 6). */
const namesOf = (area: string): string[] =>
  Object.entries(KEYS).flatMap(([name, k]) => (k.area === area && name !== 'risk' ? [name] : []));

/**
 * For the condition of a search on a fact `f`: it says how the owner decides in an area that they have switched off on
 * the page "How I do things". It stays there for them, and nobody is told of it (R-696, point 4).
 */
export const isOffWay = (f: string): string => `(${f}.predicate GLOB 'way/*' AND EXISTS (
  SELECT 1 FROM way_marks m WHERE m.state = 'off' AND ${f}.scope = 'space:' || m.space AND CASE m.key ${AREAS.map(
    (a) =>
      `WHEN '${a}' THEN ${namesOf(a)
        .map((name) => `${f}.predicate GLOB 'way/${name}*'`)
        .join(' OR ')}`,
  ).join(' ')} ELSE 0 END))`;
