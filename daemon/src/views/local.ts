import type { ChartBlock, ChoiceBlock, Json, LocalOp, SliderBlock, View } from '@xinu/proto';
import { amountOf, instant, momentOf } from './numbers.ts';
import { type Row, type State, compare, fold, isEmpty, same, textOf } from './rows.ts';

/**
 * The closed list of what a finger changes in a view with no host and no model (rule 17). The state is a flat object:
 * a control and `tabs` by their id, everything else by `<block>:<what>`. `Rules/Local.swift` in XinuKit does the same.
 */
export type Aspect = 'sort' | 'where' | 'order' | 'day' | 'new';
export const aspect = (block: string, what: Aspect): string => `${block}:${what}`;

/** The order of rows by a field; "-" before it puts the largest first. What has no value stands last. */
export function sorted(rows: readonly Row[], by: string): number[] {
  const down = by.startsWith('-');
  const field = down ? by.slice(1) : by;
  return rows
    .map((_, i) => i)
    .sort((a, b) => {
      const [x, y] = [rows[a]?.[field], rows[b]?.[field]];
      if (isEmpty(x) || isEmpty(y)) return Number(isEmpty(x)) - Number(isEmpty(y)) || a - b;
      const order = compare(x, y) ?? byText(textOf(x), textOf(y));
      return (down ? -order : order) || a - b;
    });
}

function byText(a: string, b: string): number {
  const [x, y] = [Array.from(fold(a)), Array.from(fold(b))];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i]?.codePointAt(0) ?? 0) - (y[i]?.codePointAt(0) ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return Math.sign(x.length - y.length);
}

/** An order that is the same on both apps for the same seed: by the FNV-1a hash of "seed:id". */
export function shuffled(ids: readonly string[], seed: number): string[] {
  const hash = (text: string): number =>
    Buffer.from(text).reduce((h, byte) => Math.imul(h ^ byte, 0x01000193) >>> 0, 0x811c9dc5);
  return ids
    .map((id, i) => ({ id, i, h: hash(`${seed}:${id}`) }))
    .sort((a, b) => a.h - b.h || a.i - b.i)
    .map((x) => x.id);
}

/** Where a slider stands, in words: its scale is split evenly among them. */
export function wordOf(slider: SliderBlock, value: number): string | null {
  const { words, min, max } = slider;
  if (words === undefined || words.length === 0) return null;
  const part = max > min ? (value - min) / (max - min) : 0;
  return words[Math.min(words.length - 1, Math.max(0, Math.floor(part * words.length)))] ?? null;
}

/** How strong a day of a month is tinted, 1 to 4. A day that is only marked has the strongest. */
export function tintOf(value: number | null, max: number): number {
  if (value === null) return 4;
  if (value <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}

const DAYS: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };

/** The first point of a chart that a span shows, such as "1w" or "3m", counted back from the last. */
export function firstOf(x: readonly string[], span: string): number {
  const [, count = '', unit = ''] = /^(\d+)([dwmy])$/.exec(span) ?? [];
  const last = momentOf(x.at(-1));
  if (count === '' || last === null || last.day === null) return 0;
  const from = instant(last) - Number(count) * (DAYS[unit] ?? 0) * 1440;
  const first = x.findIndex((v) => {
    const m = momentOf(v);
    return m !== null && instant(m) >= from;
  });
  return Math.max(0, first);
}

export function chartFrom(chart: ChartBlock, state: State): number {
  const chosen = chart.range === undefined ? undefined : state[chart.range];
  const span = Array.isArray(chosen) ? chosen[0] : chosen;
  return typeof span === 'string' ? firstOf(chart.x ?? [], span) : 0;
}

export const DRAWN_POINTS = 400;

/** At most `max` points of a long line: the first, the last, and the lowest and highest of each stretch between. */
export function thinned(values: readonly (number | null)[], max = DRAWN_POINTS): number[] {
  const all = values.map((_, i) => i);
  if (values.length <= max) return all;
  const parts = Math.floor((max - 2) / 2);
  const inner = values.length - 2;
  const kept = new Set([0, values.length - 1]);
  for (let p = 0; p < parts; p++) {
    let low = -1;
    let high = -1;
    for (let i = 1 + Math.floor((p * inner) / parts); i < 1 + Math.floor(((p + 1) * inner) / parts); i++) {
      const v = values[i] ?? null;
      if (v === null) continue;
      if (low < 0 || v < (values[low] ?? 0)) low = i;
      if (high < 0 || v > (values[high] ?? 0)) high = i;
    }
    if (low >= 0) kept.add(low).add(high);
  }
  return all.filter((i) => kept.has(i));
}

/** Where a quiz stands. The state of it is the numbers of the options chosen, in the order the questions came. */
export interface Quiz {
  /** The question that is shown, or null when all are answered right. */
  question: number | null;
  /** The option chosen for it, or null while it waits. */
  chosen: number | null;
  /** The place in the queue, and how many questions there are. */
  place: number;
  of: number;
  right: number;
  toRepeat: number;
}

interface QuizState {
  answers: number[];
  /** Whether the last answer is still shown. */
  shown: boolean;
}

function quizState(state: State, id: string): QuizState {
  const held = state[id];
  const o = typeof held === 'object' && held !== null && !Array.isArray(held) ? held : {};
  const answers = Array.isArray(o['answers']) ? o['answers'].filter((n) => typeof n === 'number') : [];
  return { answers, shown: o['shown'] === true };
}

/** A question missed comes back after the last one. */
export function quizOf(block: ChoiceBlock, state: State): Quiz {
  const questions = block.questions ?? [];
  const { answers, shown } = quizState(state, block.id);
  const queue = questions.map((_, i) => i);
  let right = 0;
  let missed = 0;
  answers.slice(0, 1000).forEach((option, i) => {
    const q = queue[i];
    const question = q === undefined ? undefined : questions[q];
    if (q === undefined || question === undefined) return;
    const again = i >= questions.length;
    if (question.options[option] === question.right) {
      right++;
      if (again) missed--;
    } else {
      queue.push(q);
      if (!again) missed++;
    }
  });
  const at = shown ? answers.length - 1 : answers.length;
  return {
    question: queue[at] ?? null,
    chosen: shown ? (answers.at(-1) ?? null) : null,
    place: Math.min(at + 1, questions.length),
    of: questions.length,
    right,
    toRepeat: missed,
  };
}

export function answered(block: ChoiceBlock, state: State, option: number): State {
  const { answers, shown } = quizState(state, block.id);
  if (shown || quizOf(block, state).question === null) return state;
  return { ...state, [block.id]: { answers: [...answers, option], shown: true } };
}

const without = (state: State, keys: readonly string[]): State =>
  Object.fromEntries(Object.entries(state).filter(([k]) => !keys.includes(k)));

const ORDERED = ['board', 'drawing', 'list', 'table'];

/** What a tap of the class `local` makes of the state. `open` and `copy` are the app's own and change nothing. */
export function tapped(view: View, state: State, op: LocalOp, seed = 0): State {
  const block = view.blocks.find((b) => b.id === op.block);
  if (block === undefined) return state;
  const toggled = (key: string, value: Json): State =>
    JSON.stringify(state[key]) === JSON.stringify(value) ? without(state, [key]) : { ...state, [key]: value };
  switch (op.op) {
    case 'sort':
      return op.field === undefined ? state : toggled(aspect(block.id, 'sort'), op.field);
    case 'filter':
      return op.where === undefined ? state : toggled(aspect(block.id, 'where'), { ...op.where });
    case 'show': {
      if (op.to === undefined) return state;
      if (block.type === 'tabs') return { ...state, [block.id]: op.to };
      return block.type === 'calendar' ? { ...state, [aspect(block.id, 'day')]: op.to } : state;
    }
    case 'set':
      return op.to === undefined ? state : { ...state, [block.id]: held(view, block.id, op.to) };
    case 'reset':
      return reset(view, state, block.id, op.to === 'empty');
    case 'shuffle': {
      if (!ORDERED.includes(block.type)) return state;
      return { ...state, [aspect(block.id, 'order')]: shuffled(idsOf(view, block.id), seed) };
    }
    case 'next': {
      if (block.type !== 'choice') return state;
      const { answers } = quizState(state, block.id);
      return { ...state, [block.id]: { answers, shown: false } };
    }
    case 'open':
    case 'copy':
      return state;
  }
}

/** A value inside what the control can hold. */
export function held(view: View, id: string, value: Json): Json {
  const block = view.blocks.find((b) => b.id === id);
  if (block?.type !== 'slider' && block?.type !== 'stepper') return value;
  const n = amountOf(value)?.n ?? block.value;
  const [min, max] = [block.min ?? -Infinity, block.max ?? Infinity];
  const step = block.type === 'slider' ? (block.step ?? 0) : 1;
  const from = Number.isFinite(min) ? min : 0;
  const stepped = step > 0 ? from + Math.floor((n - from) / step + 0.5) * step : n;
  return Math.min(max, Math.max(min, Number(stepped.toPrecision(12))));
}

function idsOf(view: View, id: string): string[] {
  const block = view.blocks.find((b) => b.id === id);
  if (block?.type === 'board') return block.lanes.flatMap((l) => l.tokens.map((t) => t.id ?? t.title));
  if (block?.type === 'drawing') {
    return block.shapes.filter((s) => s.kind === 'seat').map((s) => s.id ?? s.title ?? '');
  }
  if (block?.type === 'list' || block?.type === 'table') return block.rows.map((r, i) => r.id ?? String(i));
  return [];
}

/** Back to what was sent, or for "Add another" to a form with nothing in it. */
function reset(view: View, state: State, id: string, empty: boolean): State {
  const block = view.blocks.find((b) => b.id === id);
  const ids = block?.type === 'section' ? [id, ...block.blocks] : [id];
  const keys = ids.flatMap((x) => [
    x,
    ...(['sort', 'where', 'order', 'day', 'new'] as const).map((a) => aspect(x, a)),
  ]);
  const cleared = without(state, keys);
  if (!empty) return cleared;
  const blank = view.blocks
    .filter((b) => ids.includes(b.id))
    .flatMap((b): [string, Json][] => {
      if (b.type === 'choice') return [[b.id, []]];
      if (b.type === 'slider') return [[b.id, b.min]];
      if (b.type === 'stepper') return [[b.id, b.min ?? 0]];
      return b.type === 'field' || b.type === 'picker' ? [[b.id, '']] : [];
    });
  return { ...cleared, ...Object.fromEntries(blank), [aspect(id, 'new')]: true };
}

/** A chip tapped: one of a few, or one more of several. A second tap takes it back where that leaves something to say. */
export function chosen(block: ChoiceBlock, state: State, option: string): State {
  const now = state[block.id] ?? block.value ?? [];
  const list = Array.isArray(now) ? now : [now];
  const there = list.some((x) => same(x, option));
  if (block.many === true) {
    return { ...state, [block.id]: there ? list.filter((x) => !same(x, option)) : [...list, option] };
  }
  return { ...state, [block.id]: there && block.kind === 'chips' ? [] : [option] };
}

/** "29 minutes old": the clock minus the time the head shows, never typed by a bot. */
export function sayAge(now: number, asOf: number): string {
  const minutes = Math.max(0, Math.floor(now / 60_000) - Math.floor(asOf / 60_000));
  const say = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'} old`;
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return say(minutes, 'minute');
  if (minutes < 48 * 60) return say(Math.floor(minutes / 60), 'hour');
  return say(Math.floor(minutes / 1440), 'day');
}
