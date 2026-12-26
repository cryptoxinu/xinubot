import { XinuError } from '../../errors.ts';

const REASON = 'title_taken';
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Two tasks of one space never go by the same name, however it is spelt. */
export const sameTitle = (a: string, b: string): boolean => letters(a) === letters(b);
export const titleTaken = (title: string): XinuError =>
  new XinuError('conflict', `there is a task called ${title} already`, { reason: REASON, title });
/** The title that a change could not have. Null for any other fault. */
export function takenTitle(e: unknown): string | null {
  if (!(e instanceof XinuError) || e.details?.['reason'] !== REASON) return null;
  const { title } = e.details;
  return typeof title === 'string' ? title : null;
}
