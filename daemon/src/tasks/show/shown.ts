import type { OwnerAct } from '../../computers/index.ts';
import { siteKey } from '../../policy/named-sites.ts';
import type { Control } from '../learned/build.ts';
import type { Act } from '../schema/types.ts';
import { actsNamed, inOrder } from '../teach/bans.ts';

/** A field that the owner filled in, with the example that they typed. The example lives in memory alone. */
export interface ShownField {
  at: Control;
  isChoice: boolean;
  value: string;
}
/** What the owner did at one site while they showed a task (R-385). */
export interface Shown {
  origin: string;
  /** Where the page stood when they began. */
  path: string;
  /** What they filled in, and the button that searched with it. */
  searches: { fill: ShownField[]; press: Control }[];
  /** What they filled in and sent off with no button that code could press again. */
  rest: ShownField[];
  /** Something went into a field for a password, a code or a card. What it was reached nobody. */
  hasSecret: boolean;
  /** What a button that they pressed there would do beside looking something up. */
  acts: Act[];
}

const WEB = /^https?:\/\/[^\s/?#@]+$/;
/** To press one of these is no step of its own: it only puts the cursor there, or picks what was typed. */
const FIELDS: ReadonlySet<string> = new Set([
  ...['textbox', 'searchbox', 'combobox', 'spinbutton', 'listbox', 'option', 'slider', 'checkbox', 'radio'],
]);
const isNamed = (a: OwnerAct): boolean => a.role !== '' && a.label.trim() !== '';
const withoutLast = (s: string): string => [...s].slice(0, -1).join('');

/**
 * What a recording comes to. The site is the one where they typed first, and what they did at another one is dropped. Null:
 * they typed nothing into any field that has a name. The names of the controls are those of a page: they are compared and
 * never read as an order (R-700).
 */
export function shownIn(all: readonly OwnerAct[]): Shown | null {
  const origin = all.find((a) => a.kind === 'type' && isNamed(a) && WEB.test(a.origin))?.origin;
  if (origin === undefined) return null;
  const here = all.filter((a) => WEB.test(a.origin) && siteKey(a.origin) === siteKey(origin));
  const searches: Shown['searches'] = [];
  const acts: Act[] = [];
  const rest: ShownField[] = [];
  let fill = new Map<string, ShownField>();
  let hasSecret = false;
  for (const a of here) {
    // The recorder is told no path of a field that is nobody's business.
    if (a.path === '') hasSecret ||= a.kind === 'type';
    if (a.path === '' || !isNamed(a)) continue;
    const at: Control = { role: a.role, name: a.label };
    const key = JSON.stringify([a.role, a.label]);
    const was = fill.get(key);
    if (a.kind === 'type')
      fill.set(key, { at, isChoice: false, value: `${was?.value ?? ''}${a.text ?? ''}` });
    else if (a.kind === 'choose') fill.set(key, { at, isChoice: true, value: a.text ?? '' });
    else if (a.kind === 'key' && a.text === 'Backspace' && was !== undefined)
      fill.set(key, { ...was, value: withoutLast(was.value) });
    else if (a.kind === 'key' && a.text === 'Enter' && was !== undefined) {
      // The key has sent the form off, or picked what was typed: which of the two nobody knows.
      rest.push(...filled(fill));
      fill = new Map();
    } else if (a.kind === 'press' && !FIELDS.has(a.role)) {
      const named = actsNamed(a.label);
      acts.push(...named);
      if (named.length > 0) continue;
      searches.push({ fill: filled(fill), press: at });
      fill = new Map();
    }
  }
  // What they pressed after the last search is how they looked at its results.
  const last = searches.findLastIndex((s) => s.fill.length > 0);
  rest.push(...filled(fill));
  if (last < 0 && rest.length === 0) return null;
  const path = here.find((a) => a.path !== '')?.path ?? '/';
  return { origin, path, searches: searches.slice(0, last + 1), rest, hasSecret, acts: inOrder(acts) };
}
const filled = (fill: ReadonlyMap<string, ShownField>): ShownField[] =>
  [...fill.values()].filter((f) => f.value.trim() !== '').map((f) => ({ ...f, value: f.value.trim() }));
