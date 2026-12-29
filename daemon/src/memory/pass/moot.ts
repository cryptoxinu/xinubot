import { UNANSWERED, standing, overIn } from '../retrieve/unsettled.ts';
import { HIDDEN, isTombstoned } from '../tombstones.ts';
import type { Reader } from '../types.ts';
import { type Pending, REPLACE } from './apply.ts';

const CHANGED = 'What I know of that has changed since, so I changed nothing.';

/**
 * Why a question of the memory is over, or with an `answer` why just that can change nothing any more: the rows that it
 * names have ended or are forgotten, or the owner has said the thing anew. Null: it stands, or the answer changes nothing.
 */
export function whyMoot(r: Reader, cardId: string, answer?: string): string | null {
  const row = r
    .prepare(`SELECT a.after FROM memory_audit a WHERE ${UNANSWERED} AND a.target = ?`)
    .get([cardId]);
  if (typeof row?.['after'] !== 'string') return CHANGED;
  const p = JSON.parse(row['after']) as Pending;
  if (p.do === 'replace') {
    if (answer !== undefined && answer !== REPLACE) return null;
    const { instead } = p.fact;
    const isThere = instead === undefined || standing(r, [instead]).length > 0;
    return isThere && !isTombstoned(r, p.fact) ? null : CHANGED;
  }
  if (p.do === 'care') {
    const refs = overIn(p);
    if (standing(r, refs).length !== refs.length) return CHANGED;
    if (answer !== undefined && !Object.hasOwn(p.options, answer)) return null;
    const choices = answer === undefined ? Object.values(p.options) : [p.options[answer] ?? []];
    const isPast =
      choices.length > 0 &&
      choices.some((acts) =>
        acts.some(
          ({ fact, over }) =>
            standing(r, over).length < over.length || (fact !== null && isTombstoned(r, fact)),
        ),
      );
    return standing(r, [p.beside]).length > 0 && !isPast ? null : CHANGED;
  }
  const options: Record<string, string | string[]> = p.options;
  const named = answer === undefined ? Object.values(options).flat() : options[answer];
  if (named === undefined) return null;
  if (p.do === 'amend' && standing(r, [p.beside]).length === 0) return CHANGED;
  if (p.do === 'sheet') return standing(r, [p.ref]).length > 0 ? null : CHANGED;
  const ids = [named].flat();
  if (p.do === 'forget') return ids.some((id) => isKept(r, id)) ? null : CHANGED;
  return standing(r, ids).length > 0 ? null : CHANGED;
}
/** Also one that is over can be forgotten. */
const isKept = (r: Reader, id: string): boolean =>
  r.prepare(`SELECT 1 AS n FROM facts WHERE id = ? AND id NOT IN (${HIDDEN})`).get([id]) !== undefined;
