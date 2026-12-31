import type { PageView } from '../browser/tabs.ts';
import { isOptInLabel } from '../errands/words.ts';

const KEEPS_CARD =
  /\b(?:save|remember|keep|store)\b.*\b(?:card|payment|details|info(?:rmation)?|me)\b|\bcreate (?:an |my )?account\b|\bsave (?:for|my)\b|\bfaster checkout\b/i;

export interface Button {
  ref: string;
  name: string;
}
const wordsOn = (known: {
  line: { name: string };
  raw: { visibleText: string; value: string } | null;
}): string =>
  [known.line.name, known.raw?.visibleText ?? '', known.raw?.value ?? '']
    .find((x) => x.trim() !== '')
    ?.trim() ?? '';
/** What orders or pays here, in the page of the shop itself. */
export function ordersOf(page: PageView, planning = false): Button[] {
  return page
    .controls()
    .filter(
      (c) =>
        c.class === 'order' &&
        c.known.facts?.origin === page.origin &&
        c.known.facts.frameOrigin === undefined,
    )
    .filter((c) => (planning || !c.known.line.states.includes('disabled')) && c.known.raw?.tag !== 'a')
    .map((c) => ({ ref: c.ref, name: wordsOn(c.known) }))
    .filter((b) => b.name !== '');
}
/** Boxes with a tick that would keep the card, make an account or bring mail. */
export function ticked(page: PageView): Button[] {
  return page
    .controls()
    .filter((c) => c.known.raw?.inputType === 'checkbox' || c.known.line.role === 'checkbox')
    .filter((c) => c.known.raw?.isChecked === true || c.known.line.states.includes('checked'))
    .map((c) => ({ ref: c.ref, name: wordsOn(c.known) || (c.known.raw?.ask?.label ?? '') }))
    .filter((b) => KEEPS_CARD.test(b.name) || isOptInLabel(b.name));
}
