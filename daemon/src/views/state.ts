import type { Block, Json, JsonObject, View } from '@xinu/proto';
import type { RedactHit, Redactor } from '../ports.ts';
import { placeholder } from '../redact/patterns.ts';
import { movedIn } from './arrange.ts';
import { isObject, readAs } from './form.ts';
import { type Aspect, held } from './local.ts';
import { holds, momentOf } from './numbers.ts';
import { Report } from './report.ts';
import { type State, same, stateOf } from './rows.ts';

/** What stands in the controls of a view, as a tap brings it from an app. It is data of others until it is read here. */

const ASPECTS: Record<Aspect, (v: Json) => boolean> = {
  sort: (v) => isShort(v, 61),
  where: (v) => {
    const report = new Report();
    return readAs({ $ref: '#/$defs/Filter' }, v, '', report) !== undefined && report.count === 0;
  },
  // Every thing of a full board, and the mark of each lane before its own.
  order: (v) => Array.isArray(v) && v.length <= 500 && v.every((x) => isShort(x, 61)),
  day: (v) => v === '' || (isShort(v, 10) && momentOf(v)?.day != null),
  new: (v) => typeof v === 'boolean',
};
const isShort = (v: Json, max: number): v is string => typeof v === 'string' && v.length <= max;
const isWhole = (v: Json): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * The state that these values make. An app may hold what stood in the view before the bot changed it: what is not there
 * any more, or is of another kind, is left out, and what lies outside of a range is held to it. The rest counts.
 */
export function stateFrom(view: View, values: JsonObject): State {
  const blocks = new Map(view.blocks.map((b) => [b.id, b]));
  const state: [string, Json][] = [];
  for (const [key, value] of Object.entries(values)) {
    // An id has no colon.
    const [id = '', what, ...rest] = key.split(':');
    const block = blocks.get(id);
    if (block === undefined || rest.length > 0) continue;
    if (what === undefined) {
      const read = valueFor(view, block, value);
      if (read !== undefined) state.push([key, read]);
    } else if (Object.hasOwn(ASPECTS, what) && ASPECTS[what as Aspect](value)) state.push([key, value]);
  }
  return Object.fromEntries(state);
}

function valueFor(view: View, b: Block, v: Json): Json | undefined {
  switch (b.type) {
    case 'slider':
    case 'stepper':
      return typeof v === 'number' && holds(v) ? held(view, b.id, v) : undefined;
    case 'choice': {
      if (b.kind === 'quiz') return quiz(v);
      const list = Array.isArray(v) ? v : [v];
      const there = list.filter((x) => (b.options ?? []).some((o) => same(x, o.id ?? o.title)));
      if (there.length === 0 && list.length > 0) return undefined;
      return b.many === true ? there : there.slice(0, 1);
    }
    case 'picker': {
      if (v === '') return v;
      if (b.kind === 'date') return isShort(v, 10) && momentOf(v)?.day != null ? v : undefined;
      return (b.options ?? []).some((o) => same(v, o.id ?? o.title)) ? v : undefined;
    }
    case 'field':
      return isShort(v, 4000) ? v : undefined;
    case 'tabs':
      return b.tabs.some((t, i) => same(v, t.id ?? t.title) || same(v, t.title) || v === i) ? v : undefined;
    case 'text':
    case 'stat':
    case 'chart':
    case 'list':
    case 'table':
    case 'timeline':
    case 'calendar':
    case 'board':
    case 'media':
    case 'map':
    case 'tree':
    case 'drawing':
    case 'button':
    case 'timer':
    case 'section':
    case 'columns':
    case 'strip':
    case 'left_out':
      return undefined;
  }
}

function quiz(v: Json): Json | undefined {
  if (!isObject(v)) return undefined;
  const { answers, shown, ...rest } = v;
  if (!Array.isArray(answers) || answers.length > 1000 || !answers.every(isWhole)) return undefined;
  if (Object.keys(rest).length > 0 || (shown !== undefined && typeof shown !== 'boolean')) return undefined;
  return v;
}

/**
 * What the bot is told of the controls: each with what stands in it, touched or not, and of a board, a plan or a tree
 * what the owner has moved in it. How rows are sorted is not said.
 */
export function controlsOf(view: View, state: State): JsonObject {
  const all = { ...stateOf(view), ...state };
  const held = Object.entries(all).filter(([k]) => !k.includes(':'));
  return { ...Object.fromEntries(held), ...movedIn(view, state) };
}

/** What was typed, as it may be kept: without a value that is withheld, and without the parts of a card. */
export function cleanState(redactor: Pick<Redactor, 'redactJson'>, state: State): State {
  const { value, hits } = redactor.redactJson(state, 'store', null);
  return withoutCardParts(value as State, hits);
}

/** The date to which a card is good, and a group of three or four digits: its code. */
const CARD_PART = /(?<![\d.,])(?:(?:0?[1-9]|1[0-2])\s?[/-]\s?(?:20)?\d{2}|\d{3,4})(?![\d]|[.,]\d)/g;
/**
 * Where the number of a card was taken out, its date and its code go too: beside the number in the same text, and in a
 * field that holds nothing else. No card asks for them, but someone may type them all the same.
 */
export function withoutCardParts(state: State, hits: readonly RedactHit[]): State {
  if (!hits.some((h) => h.kind === 'card_number')) return state;
  const gone = placeholder('card_number');
  const alone = (v: string): boolean => v.trim().replace(CARD_PART, '') === '';
  return Object.fromEntries(
    Object.entries(state).map(([k, v]) => [
      k,
      typeof v === 'string' && (v.includes(gone) || alone(v)) ? v.replace(CARD_PART, gone) : v,
    ]),
  );
}
