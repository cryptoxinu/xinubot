import { createHash } from 'node:crypto';
import type { VmElement, VmSight } from '@xinu/proto';
import { headOf } from '../tools/cut.ts';

/** What a bot has seen last. A step rests on it: its elements by number, and the control under which it was seen. */
export interface Seen {
  sight: VmSight;
  gen: number;
  /** Of what is on the screen. Two looks with the same one show nothing new. */
  digest: string;
}
export interface Point {
  x: number;
  y: number;
}

/** So few things to use say that the program tells nothing of itself, and only a picture shows what is there. */
const FEW = 3;
const DEEPEST = 8;
const LINE = 400;
export const MOST_OUTLINE = 12_000;
/** What can be used, as `SightReader` of the guest names it. */
const USABLE: ReadonlySet<string> = new Set([
  ...[
    'button',
    'checkbox',
    'radio button',
    'pop-up',
    'menu button',
    'menu item',
    'link',
    'slider',
    'stepper',
  ],
  ...['disclosure', 'color', 'row', 'dock item', 'field', 'text area', 'date', 'time', 'switch', 'tab'],
  ...['search field', 'password field'],
]);

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The menus of a program are always told, so they do not count. */
export const saysLittle = (s: VmSight): boolean => s.elements.filter((e) => USABLE.has(e.role)).length < FEW;

/** The smallest thing at this place. */
export function under(s: VmSight, { x, y }: Point): VmElement | null {
  const at = s.elements.filter((e) => x >= e.x && y >= e.y && x <= e.x + e.width && y <= e.y + e.height);
  return at.toSorted((a, b) => a.width * a.height - b.width * b.height)[0] ?? null;
}

/** `picture`: of a program that says little of itself, its picture tells whether anything has changed. */
export function digestOf(s: VmSight, picture: Uint8Array | null): string {
  const hash = createHash('sha256');
  const things = s.elements.map((e) => [e.role, e.label, e.value ?? '', e.states, Math.round(e.y)]);
  hash.update(JSON.stringify([s.app?.id ?? '', s.window, things]));
  if (picture !== null) hash.update(picture);
  return hash.digest('hex');
}

/** Bind a decision to all the controls, values, positions and states. Only the look number changes on a reread. */
export function viewOf(s: VmSight): string {
  const elements = s.elements.map((e) => [
    e.ref,
    e.role,
    e.label,
    e.value,
    e.states,
    e.depth,
    e.x,
    e.y,
    e.width,
    e.height,
  ]);
  const app = [s.app?.id, s.app?.name, s.app?.running];
  return createHash('sha256')
    .update(JSON.stringify([app, s.window, elements, s.cut]))
    .digest('hex');
}

/** `12.4`: the fourth thing of the twelfth look. */
export const refOf = (s: VmSight, e: VmElement): string => `${s.number}.${e.ref}`;

/** The text of a look, a line for each thing. All of it is the guest's word. */
export function outlineOf(s: VmSight, o: { at?: Point; places?: boolean } = {}): string {
  const pointed = o.at === undefined ? null : under(s, o.at);
  const lines = s.elements.map((e) => {
    const said = [
      `${' '.repeat(Math.min(e.depth, DEEPEST))}- ${e.role}`,
      ...(e.label === '' ? [] : [JSON.stringify(oneLine(e.label))]),
      `[${refOf(s, e)}]`,
      ...(e.states.length === 0 ? [] : [`(${e.states.join(', ')})`]),
      ...(o.places === true ? [`at ${Math.round(e.x + e.width / 2)},${Math.round(e.y + e.height / 2)}`] : []),
    ].join(' ');
    const value = e.value === undefined ? '' : `: ${oneLine(e.value)}`;
    return `${headOf(said + value, LINE)}${e === pointed ? ' <- the place that was asked for' : ''}`;
  });
  const all = lines.join('\n');
  const isShort = all.length <= MOST_OUTLINE;
  // Whatever was asked about stands there, however long the rest is.
  const mine = isShort || pointed === null ? [] : [lines[s.elements.indexOf(pointed)] ?? ''];
  const cut =
    isShort && !s.cut ? [] : ['There is more in this window: scroll, or make it smaller by a search.'];
  return [isShort ? all : headOf(all, MOST_OUTLINE), ...mine, ...cut].join('\n');
}
