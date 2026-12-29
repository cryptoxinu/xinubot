import { isDeepStrictEqual } from 'node:util';
import type { Ability, Value } from '../model.ts';

/** How the rule stands in the text of its sheet (`scheduler/sheet.ts`): under this line, each of its own lines set in. */
const HEAD = 'Job "house" with:';
const INDENT = '    ';

interface Read {
  when?: { presence?: unknown } | null;
  do?: unknown;
}
type Act = { part?: unknown; ability?: unknown; value?: unknown } | null;

/**
 * Whether a sheet that the owner signed is of a rule that sets this thing to this as they arrive (R-478, point 4). Its later
 * steps open nothing. A text in which more than one rule seems to stand says nothing for certain, so it opens nothing.
 */
export function opensOnArrival(sheet: string, w: { part: string; ability: Ability; value: Value }): boolean {
  const lines = sheet.split('\n');
  const at = lines.indexOf(HEAD);
  if (at < 0 || lines.lastIndexOf(HEAD) !== at) return false;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => !l.startsWith(INDENT));
  const own = (end < 0 ? rest : rest.slice(0, end)).map((l) => l.slice(INDENT.length));
  const rule = readRule(own.join('\n'));
  if (rule?.when?.presence !== 'i_arrive' || !Array.isArray(rule.do)) return false;
  return (rule.do as readonly Act[]).some(
    (a) => a?.part === w.part && a.ability === w.ability && isDeepStrictEqual(a.value, w.value),
  );
}
function readRule(text: string): Read | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}
