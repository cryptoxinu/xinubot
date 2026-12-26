import type { BrowserAct, BrowserKey, ControlFacts, FormOfControl } from '../../src/browser/classify.ts';

/** A form with nothing of money in it, unless a test says so. */
export const form = (o: Partial<FormOfControl> = {}): FormOfControl => ({
  ...{ method: 'post', actionOrigin: 'https://shop.example.com', isSearch: false, hasTypedText: false },
  ...{ submits: [], passwordFields: 0 },
  payment: { fields: 0, frames: 0, amounts: 0, unreadable: 0, freeWords: [], chargeWords: [] },
  ...o,
});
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
