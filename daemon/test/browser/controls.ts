import type { BrowserAct, BrowserKey, ControlFacts, FormOfControl } from '../../src/browser/classify.ts';
import type { FormAsks, PageFacts } from '../../src/browser/lookup.ts';

/** A form with nothing of money in it, unless a test says so. */
export const form = (o: Partial<FormOfControl> = {}): FormOfControl => ({
  ...{ method: 'post', actionOrigin: 'https://shop.example.com', isSearch: false, hasTypedText: false },
  ...{ submits: [], passwordFields: 0 },
  payment: { fields: 0, frames: 0, amounts: 0, unreadable: 0, freeWords: [], chargeWords: [] },
  ...o,
});
export const asks = (o: Partial<FormAsks> = {}): FormAsks => ({
  ...{ contact: 0, mail: 0, long: 0, file: 0, code: 0, plain: 2 },
  ...o,
});
export const page = (o: Partial<PageFacts> = {}): PageFacts => ({
  ...{ contact: 0, mail: 0, drafts: 0, payment: 0, commits: [], sums: [], stakes: [], hasUnread: false },
  ...o,
});
/** A form that is sent by POST with typed text in it, as a search of flights is. */
export const search = (o: Partial<FormOfControl> = {}): FormOfControl =>
  form({ isReal: true, hasTypedText: true, asks: asks(), actionPath: '/flights/results', ...o });
/** A button without anything special. */
export const control = (name: string, o: Partial<ControlFacts> = {}): ControlFacts => ({
  ...{ role: 'button', name, visibleText: name, tag: 'button', origin: 'https://shop.example.com' },
  ...{ submits: false, opensMenu: false, isPaging: false, isTab: false, isCalendar: false },
  ...{ opensFileChooser: false, inNotice: false },
  takesText:
    ['textbox', 'searchbox', 'spinbutton', 'slider'].includes(o.role ?? '') ||
    (o.role === 'combobox' && o.tag === 'input'),
  ...o,
});
export function actOf(kind: string): BrowserAct {
  const ref = 'e1';
  switch (kind) {
    case 'click':
    case 'hover':
      return { kind, ref };
    case 'type':
      return { kind, ref, text: 'x' };
    case 'select':
      return { kind, ref, values: ['x'] };
    case 'upload':
      return { kind, ref, files: ['files/x'] };
    case 'scroll':
      return { kind, direction: 'down' };
    default:
      return { kind: 'key', key: kind as BrowserKey, ref };
  }
}
