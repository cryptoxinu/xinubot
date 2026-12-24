import type { Block, Json, JsonObject, View } from '@xinu/proto';
import { isObject, readAs } from './form.ts';
import { type Aspect, held } from './local.ts';
import { momentOf } from './numbers.ts';
import { Report } from './report.ts';
import { type State, same, stateOf } from './rows.ts';

/** What stands in the controls of a view, as a tap brings it from an app. It is data of others until it is read here. */

const ASPECTS: Record<Aspect, (v: Json) => boolean> = {
  sort: (v) => isShort(v, 61),
  where: (v) => {
    const report = new Report();
    return readAs({ $ref: '#/$defs/Filter' }, v, '', report) !== undefined && report.count === 0;
  },
  order: (v) => Array.isArray(v) && v.length <= 400 && v.every((x) => isShort(x, 60)),
  day: (v) => v === '' || (isShort(v, 10) && momentOf(v)?.day != null),
  new: (v) => typeof v === 'boolean',
};
const isShort = (v: Json, max: number): v is string => typeof v === 'string' && v.length <= max;
const isWhole = (v: Json): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * The state that these values make, or the name of the first that the view has no place for: a control that is not in
 * it, an option that it does not offer, a value of another kind.
 */
export function stateFrom(view: View, values: JsonObject): { state: State } | { wrong: string } {
  const blocks = new Map(view.blocks.map((b) => [b.id, b]));
  const state: [string, Json][] = [];
  for (const [key, value] of Object.entries(values)) {
    // An id has no colon.
    const [id = '', what, ...rest] = key.split(':');
    const block = blocks.get(id);
    if (block === undefined || rest.length > 0) return { wrong: key };
    if (what === undefined) {
      const read = valueFor(view, block, value);
      if (read === undefined) return { wrong: key };
      state.push([key, read]);
    } else {
      if (!Object.hasOwn(ASPECTS, what) || !ASPECTS[what as Aspect](value)) return { wrong: key };
      state.push([key, value]);
    }
  }
  return { state: Object.fromEntries(state) };
}

function valueFor(view: View, b: Block, v: Json): Json | undefined {
  switch (b.type) {
    case 'slider':
    case 'stepper':
      return typeof v === 'number' && Number.isFinite(v) ? held(view, b.id, v) : undefined;
    case 'choice': {
      if (b.kind === 'quiz') return quiz(v);
      const list = Array.isArray(v) ? v : [v];
      const fits = list.every((x) => (b.options ?? []).some((o) => same(x, o.id ?? o.title)));
      return fits && (b.many === true || list.length <= 1) ? list : undefined;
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

/** What the bot is told of the controls: each with what stands in it, touched or not. How rows are sorted is not said. */
export function controlsOf(view: View, state: State): JsonObject {
  const all = { ...stateOf(view), ...state };
  return Object.fromEntries(Object.entries(all).filter(([k]) => !k.includes(':')));
}
