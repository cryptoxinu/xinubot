import type { Action, Block, View } from '@xinu/proto';
import { standsOn } from './operands.ts';
import type { Report } from './report.ts';
import { fold, isWorked } from './rows.ts';

/** Which controls something reads. A slider that moves nothing is a promise that the view does not keep. */

const SMALL = new Set(
  'a an and at by do for how i if in is it me my of on or the this to what with you your per much many'.split(
    ' ',
  ),
);
const wordsOf = (text: string): string[] =>
  (fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !SMALL.has(w));

function readBy(view: View): Set<string> {
  const read = new Set<string>();
  const walk = (v: unknown, key: string): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
    if (typeof v !== 'object' || v === null)
      return void (key === 'control' && typeof v === 'string' && read.add(v));
    if (isWorked(v) && 'a' in v) for (const id of standsOn(v)) read.add(id);
    for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(view.blocks, '');
  walk(view.aside, '');
  for (const b of view.blocks) if (b.when !== undefined) read.add(b.when.field);
  for (const a of view.actions ?? [])
    for (const control of Object.values(a.does.record?.fields ?? {}))
      if (typeof control === 'string') read.add(control);
  return read;
}

/** "with these values" names them all. */
const THE_VALUES =
  /\b(?:these|those|the|my) (?:values?|settings?|choices?|answers?|numbers?|amounts?|weights?)\b|\bas (?:i )?(?:set|chose|chosen)\b|\bwhat i (?:set|chose|picked)\b/i;

/** An `ask` reads the controls that stand in one section with its button, and those that its words name. */
function asks(view: View, slider: Extract<Block, { type: 'slider' }>): boolean {
  const all = (view.actions ?? []).filter((a) => a.does.ask !== undefined);
  const names = new Set(wordsOf(`${slider.label} ${slider.id}`));
  if (all.some((a) => THE_VALUES.test(a.does.ask ?? ''))) return true;
  if (all.some((a) => wordsOf(`${a.label} ${a.does.ask ?? ''}`).some((w) => names.has(w)))) return true;
  const isAsk = (id: string | undefined): boolean => all.some((a: Action) => a.id === id);
  const buttons = new Set(view.blocks.flatMap((b) => (b.type === 'button' && isAsk(b.action) ? [b.id] : [])));
  return view.blocks.some(
    (b) =>
      ('blocks' in b && b.blocks.includes(slider.id) && b.blocks.some((id) => buttons.has(id))) ||
      (b.type === 'section' && b.blocks.includes(slider.id) && isAsk(b.action)),
  );
}

export function checkSliders(view: View, bad: ReadonlySet<string>, report: Report): void {
  const read = readBy(view);
  for (const b of view.blocks) {
    if (b.type !== 'slider' || read.has(b.id) || bad.has(b.id) || asks(view, b)) continue;
    // What would read it may be the part at fault.
    if (bad.size > 0) continue;
    report.fault(
      `blocks.${b.id}`,
      'nothing_reads',
      `nothing reads this slider, so it moves nothing. Name it in a value, {"rule":"per","a":"3000 EUR","b":${JSON.stringify(b.id)}}, in \`parts\` of a column of the kind score, or in the words of an \`ask\`; else leave it out`,
    );
  }
}
