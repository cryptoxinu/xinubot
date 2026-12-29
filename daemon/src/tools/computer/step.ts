import type { JsonObject, VmDoing, VmElement, VmTarget } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { WEIGHTS, type Weight } from '../../desk/presses.ts';
import { type Seen, under } from '../../desk/sight.ts';

/** What the bot says that a step does beyond this Mac or for good. It is what the owner reads and signs. */
export interface Outside {
  kind: Weight;
  what: string;
  account?: string;
  attachments?: string[];
  to?: string[];
  text?: string;
}
export interface ActArgs {
  step: (typeof STEPS)[number];
  ref?: string;
  x?: number;
  y?: number;
  text?: string;
  replace?: boolean;
  paragraphs?: boolean;
  keys?: string;
  direction?: 'up' | 'down' | 'left' | 'right';
  amount?: number;
  toRef?: string;
  toX?: number;
  toY?: number;
  outside?: Outside;
}
/** A step as Xinu Host takes it, with what the bot has seen at its place. */
export interface Step {
  target: VmTarget | undefined;
  /** What lies there as far as the last look tells, or what has the keyboard. */
  element: VmElement | null;
  /** More than one for paragraphs or a long text. */
  acts: VmDoing[];
  /** In words of code, the same for the same step, also after another look. */
  words: string;
  /** Whether it could do something beyond this Mac. */
  isPress: boolean;
}

export const STEPS = [
  ...(['click', 'double_click', 'right_click', 'hover', 'type', 'keys', 'scroll', 'drag', 'wait'] as const),
] as const;
export const LONGEST_TEXT = 4000;
const MOST_PARAGRAPHS = 60;
/** Points for each unit of `amount`: about a third of a window. */
const SCROLLS = 250;

const place = { type: 'number', minimum: 0, maximum: 5000 };
const ref = { type: 'string', maxLength: 20 };
export const ACT: JsonObject = {
  type: 'object',
  properties: {
    ...{ step: { type: 'string', enum: [...STEPS] }, ref, x: place, y: place },
    ...{ text: { type: 'string', maxLength: LONGEST_TEXT }, replace: { type: 'boolean' } },
    ...{ paragraphs: { type: 'boolean' }, keys: { type: 'string', maxLength: 60 } },
    direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
    ...{ amount: { type: 'integer', minimum: 1, maximum: 20 }, toRef: ref, toX: place, toY: place },
    outside: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: [...WEIGHTS] },
        what: { type: 'string', minLength: 1, maxLength: 300 },
        account: { type: 'string', minLength: 1, maxLength: 300 },
        attachments: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 300 }, maxItems: 50 },
        to: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 50 },
        text: { type: 'string', maxLength: 8000 },
      },
      required: ['kind', 'what'],
      additionalProperties: false,
    },
  },
  required: ['step'],
  additionalProperties: false,
};

const invalid = (why: string): XinuError => new XinuError('invalid_argument', why);

// -- Keys

const HELD: Readonly<Record<string, string>> = {
  ...{ cmd: 'MetaLeft', command: 'MetaLeft', meta: 'MetaLeft', ctrl: 'ControlLeft', control: 'ControlLeft' },
  ...{ alt: 'AltLeft', option: 'AltLeft', opt: 'AltLeft', shift: 'ShiftLeft' },
};
const NAMED: Readonly<Record<string, string>> = {
  ...{ enter: 'Enter', return: 'Enter', tab: 'Tab', space: 'Space', esc: 'Escape', escape: 'Escape' },
  ...{ backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End', pageup: 'PageUp' },
  ...{ pagedown: 'PageDown', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' },
  ...{ '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash' },
  ...{ ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '`': 'Backquote' },
};
/** They only move about. */
const MOVES: ReadonlySet<string> = new Set([
  ...[
    'Tab',
    'Escape',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ],
]);
const MOST_KEYS = 5;
const LOCAL = new Set([
  'field',
  'text area',
  'search field',
  'password field',
  'menu button',
  'menu',
  'menu bar item',
  'pop-up',
  'tab',
  'scroll bar',
  'splitter',
]);
const EDIT_KEYS = new Set(['KeyA', 'KeyC', 'KeyF', 'KeyS', 'KeyV', 'KeyX', 'KeyZ']);

/** `cmd+shift+s` as the web names those keys. */
export function keysIn(text: string): string[] {
  const parts = text
    .toLowerCase()
    .split('+')
    .map((x) => x.trim());
  const last = parts.pop() ?? '';
  const held = parts.map((p) => HELD[p] ?? null);
  const key = NAMED[last] ?? (/^[a-z]$/.test(last) ? `Key${last.toUpperCase()}` : null);
  const code = key ?? (/^\d$/.test(last) ? `Digit${last}` : null);
  if (code === null || held.includes(null) || held.length >= MOST_KEYS)
    throw invalid('`keys` is one key with those held before it, as `cmd+s`, `shift+tab`, `enter` or `esc`');
  return [...new Set(held.flatMap((h) => h ?? [])), code];
}

// -- A step

function elementOf(seen: Seen, given: string): VmElement {
  const [, look, n] = /^(\d+)\.(\d+)$/.exec(given.trim()) ?? [];
  if (look === undefined) throw invalid('a `ref` is the number in brackets of the last look, as `12.4`');
  const element = seen.sight.elements.find((e) => e.ref === Number(n));
  if (Number(look) !== seen.sight.number || element === undefined)
    throw new XinuError('stale_reference', 'this `ref` is of an earlier look: take one of the last');
  return element;
}
function placeOf(
  seen: Seen,
  o: { ref?: string | undefined; x?: number | undefined; y?: number | undefined },
): { target: VmTarget; element: VmElement | null; at: { x: number; y: number } } | null {
  if (o.ref !== undefined) {
    const element = elementOf(seen, o.ref);
    const { ref, role, label, x, y, width, height } = element;
    return {
      ...{ target: { sight: seen.sight.number, ref, role, label }, element },
      at: { x: x + width / 2, y: y + height / 2 },
    };
  }
  if (o.x === undefined || o.y === undefined) return null;
  const at = { x: o.x, y: o.y };
  const element = under(seen.sight, at);
  const found = element === null ? {} : { ref: element.ref, role: element.role, label: element.label };
  return { target: { ...at, sight: seen.sight.number, ...found }, element, at };
}

const named = (e: VmElement | null, target: VmTarget | undefined): string => {
  if (e !== null) return ` ${e.role} ${JSON.stringify(e.label)}`;
  return target === undefined ? '' : ` at ${Math.round(target.x ?? 0)},${Math.round(target.y ?? 0)}`;
};

export function stepOf(seen: Seen, args: ActArgs): Step {
  const there = placeOf(seen, args);
  const target = there?.target;
  const focused = seen.sight.elements.find((e) => e.states.includes('focused')) ?? null;
  const element = there === null ? focused : there.element;
  const at = named(there?.element ?? null, target);
  const needsPlace = (): void => {
    if (there === null) throw invalid(`\`${args.step}\` needs a \`ref\`, or \`x\` and \`y\` of a picture`);
  };
  const step = (acts: VmDoing[], words: string, isPress: boolean): Step => ({
    ...{ target, element, acts, words, isPress },
  });
  switch (args.step) {
    case 'click':
    case 'double_click': {
      needsPlace();
      const count = args.step === 'click' ? 1 : 2;
      return step(
        [{ kind: 'click', count }],
        `${count === 1 ? 'press' : 'press twice'}${at}`,
        !LOCAL.has(element?.role ?? ''),
      );
    }
    case 'right_click':
      needsPlace();
      return step([{ kind: 'click', button: 'right' }], `open the menu of${at}`, false);
    case 'hover':
      needsPlace();
      return step([{ kind: 'hover' }], `point at${at}`, false);
    case 'scroll': {
      needsPlace();
      const by = (args.amount ?? 2) * SCROLLS;
      const { direction = 'down' } = args;
      const [dx, dy] = { up: [0, -by], down: [0, by], left: [-by, 0], right: [by, 0] }[direction];
      return step([{ kind: 'scroll', dx: dx ?? 0, dy: dy ?? 0 }], `scroll ${direction}${at}`, false);
    }
    case 'drag': {
      needsPlace();
      const to = placeOf(seen, { ref: args.toRef, x: args.toX, y: args.toY });
      if (to === null) throw invalid('`drag` needs `toRef`, or `toX` and `toY`');
      const act: VmDoing = {
        kind: 'drag',
        toX: to.at.x,
        toY: to.at.y,
        ...(to.target.ref === undefined ? {} : { toRef: to.target.ref }),
      };
      return step([act], `drag${at} to${named(to.element, to.target)}`, true);
    }
    case 'keys': {
      if (there !== null && (element === null || element !== focused))
        throw new XinuError('stale_reference', 'the keyboard is elsewhere: look again');
      const keys = keysIn(args.keys ?? '');
      const isMove = keys.every((k) => MOVES.has(k) || k === 'ShiftLeft');
      const switchesTab =
        keys.at(-1) === 'Tab' ||
        (keys.length === 2 && keys[0] === 'MetaLeft' && /^Digit[1-9]$/.test(keys[1] ?? ''));
      const edit =
        keys.length === 2 &&
        keys[0] === 'MetaLeft' &&
        EDIT_KEYS.has(keys[1] ?? '') &&
        element?.states.includes('editable');
      return step(
        [{ kind: 'keys', keys }],
        `press the keys ${args.keys ?? ''}${at}`,
        !isMove && !edit && !switchesTab,
      );
    }
    case 'type': {
      if (args.text === undefined || args.text === '') throw invalid('`type` needs `text`');
      if (
        !element?.states.includes('secret') &&
        (!element?.states.includes('editable') || element.states.includes('disabled'))
      )
        throw invalid('choose a field that takes text');
      return typed(args, step, at);
    }
    case 'wait':
      return step([], 'wait', false);
  }
}

/** A line break goes in with Shift, so a field that sends at Return sends nothing. Paragraphs need Return itself. */
function typed(
  { text = '', replace, paragraphs }: ActArgs,
  step: (acts: VmDoing[], words: string, isPress: boolean) => Step,
  at: string,
): Step {
  const words = `type ${JSON.stringify(text)}${at}${paragraphs ? ' with Return between paragraphs' : ''}`;
  const acts: VmDoing[] = [];
  let part = '';
  const flush = (): void => {
    if (part !== '')
      acts.push({ kind: 'text', text: part, ...(acts.length === 0 && replace ? { replace } : {}) });
    part = '';
  };
  let breaks = 0;
  for (const { segment: letter } of new Intl.Segmenter().segment(text)) {
    if (letter.length > 512) throw invalid('a single character is too long to type');
    if (letter === '\t' || /^[\r\n]+$/.test(letter)) {
      if (++breaks >= MOST_PARAGRAPHS) throw invalid('too many breaks at once');
      flush();
      acts.push({
        kind: 'keys',
        keys: letter === '\t' ? ['Tab'] : paragraphs ? ['Enter'] : ['ShiftLeft', 'Enter'],
      });
      continue;
    }
    if (part.length + letter.length > 512) flush();
    part += letter;
  }
  flush();
  return step(acts, words, paragraphs === true && /[\r\n]/.test(text));
}
