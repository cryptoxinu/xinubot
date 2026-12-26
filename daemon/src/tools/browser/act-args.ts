import type { BrowserAct, BrowserKey } from '../../browser/classify.ts';
import { XinuError } from '../../errors.ts';

/** Named in a refusal and not in the schema: a model knows them, and each request would pay for the list. */
const KEYS: readonly unknown[] = [
  ...['Enter', 'Tab', 'Escape', 'Backspace', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  ...['PageUp', 'PageDown', 'Home', 'End'],
];
const KINDS = ['click', 'hover', 'type', 'select', 'key', 'scroll', 'upload'];
export const REF = { type: 'string', pattern: '^(?:f\\d+)*e\\d+$', maxLength: 40 };

/** One flat shape for the model, because every request pays for its words. `actIn` takes only what fits together. */
export const ACTION = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: KINDS },
    ref: REF,
    text: { type: 'string', maxLength: 10_000 },
    replace: { type: 'boolean' },
    values: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', maxLength: 500 } },
    key: { type: 'string', maxLength: 20 },
    direction: { type: 'string', enum: ['up', 'down'] },
    pages: { type: 'integer', minimum: 1, maximum: 5 },
    files: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', maxLength: 4096 } },
  },
  required: ['kind'],
  additionalProperties: false,
};
/** The fields of each kind; one with `?` may be missing. */
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  ...{ click: ['ref'], hover: ['ref'], type: ['ref', 'text', 'replace?'], select: ['ref', 'values'] },
  ...{ key: ['key', 'ref?'], scroll: ['direction', 'pages?', 'ref?'], upload: ['ref', 'files'] },
};

export function actIn(given: Record<string, unknown>): BrowserAct {
  const kind = String(given['kind']);
  const fields = FIELDS[kind] ?? [];
  const names = new Set(fields.map((f) => f.replace('?', '')));
  const missing = fields.find((f) => !f.endsWith('?') && given[f] === undefined);
  const extra = Object.keys(given).find((k) => k !== 'kind' && !names.has(k));
  if (missing !== undefined) throw new XinuError('invalid_argument', `the action ${kind} needs ${missing}`);
  if (extra !== undefined) throw new XinuError('invalid_argument', `the action ${kind} takes no ${extra}`);
  if (kind === 'key' && !KEYS.includes(given['key']))
    throw new XinuError('invalid_argument', `the key is one of ${KEYS.join(', ')}`);
  const act = given as BrowserAct;
  // Where the cursor stands is known to the page alone, so nobody could say what would be sent.
  if (act.kind === 'key' && act.ref === undefined && PRESSING.has(act.key))
    throw new XinuError('invalid_argument', `name the ref of the control that ${act.key} is for`);
  return act;
}
const PRESSING: ReadonlySet<BrowserKey> = new Set<BrowserKey>(['Enter', 'Space', 'Backspace']);
